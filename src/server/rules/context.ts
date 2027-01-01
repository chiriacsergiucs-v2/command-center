import { AsyncLocalStorage } from 'node:async_hooks';
import vm from 'node:vm';
import type { EvalContext, SessionFilter } from '../../shared/rules.js';
import type { Db } from '../db.js';
import { AppError } from '../errors.js';
import { sessionTags } from '../ingestion/store.js';

// Holds the largest conversation an import accepts: a shorter cut reports "no match" for text that is there.
const MAX_REGEX_INPUT = 10 * 1024 * 1024;
const REGEX_TIMEOUT_MS = 50;

const testScript = new vm.Script('new RegExp(pattern, flags).test(input)');
const matchScript = new vm.Script('Array.from(input.matchAll(new RegExp(pattern, flags)), (m) => m[1] ?? m[0]).slice(0, 100)');

/** Regex time one rule run or preview may spend in total: the event loop is blocked meanwhile. */
const REGEX_BUDGET_MS = 500;
const budget = new AsyncLocalStorage<{ left: number }>();
/** Everything `run` matches, across all values and awaits, shares one budget. */
export const withRegexBudget = <T>(run: () => T): T => budget.run({ left: REGEX_BUDGET_MS }, run);
// Reused: a new context per value would cost more than the matching.
const sandbox = vm.createContext({});

// User patterns can backtrack catastrophically (E6): the time limit interrupts them, and the input is capped.
function sandboxed(script: vm.Script, pattern: string, flags: string, input: string): unknown {
  const shared = budget.getStore();
  const timeout = Math.floor(Math.min(REGEX_TIMEOUT_MS, shared?.left ?? REGEX_TIMEOUT_MS));
  const tooLong = () => new AppError(422, 'Regular expression took too long; simplify the pattern');
  if (timeout < 1) throw tooLong();
  const started = performance.now();
  try {
    Object.assign(sandbox, { pattern, flags, input: input.slice(0, MAX_REGEX_INPUT) });
    return script.runInContext(sandbox, { timeout });
  } catch (e) {
    // A pattern saved before it was checked with the 'u' flag. The error comes from the sandbox realm.
    if ((e as Error).name === 'SyntaxError') throw new AppError(422, `Invalid regular expression: ${(e as Error).message}`);
    if ((e as { code?: string }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
    throw tooLong();
  } finally {
    Object.assign(sandbox, { input: '' });
    if (shared) shared.left -= performance.now() - started;
  }
}
export const regexTest = (pattern: string, flags: string, input: string): boolean => sandboxed(testScript, pattern, flags, input) === true;
export const regexMatches = (pattern: string, input: string): string[] => Array.from(sandboxed(matchScript, pattern, 'giu', input) as string[]);

export interface Message {
  id: string;
  idx: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
}

export interface SessionData {
  id: string;
  revision: number;
  title: string | null;
  startedAt: string;
  isExecution: boolean;
  messages: Message[];
  context: EvalContext;
}

export function loadSession(db: Db, sessionId: string): SessionData | null {
  const s = db
    .prepare(
      `SELECT s.*, src.slug AS source_slug, p.name AS project_name, r.name AS repo_name, w.name AS workspace_name,
       EXISTS (SELECT 1 FROM executions e WHERE e.session_id = s.id) AS is_execution
     FROM sessions s JOIN sources src ON src.id = s.source_id
     LEFT JOIN projects p ON p.id = s.project_id LEFT JOIN projects r ON r.id = s.repo_id LEFT JOIN projects w ON w.id = s.workspace_id
     WHERE s.id = ? AND s.deleted_at IS NULL`,
    )
    .get(sessionId) as (Record<string, string | null> & { current_revision: number; is_execution: number }) | undefined;
  if (!s) return null;
  const messages = db.prepare('SELECT id, idx, role, content FROM messages WHERE session_id = ? ORDER BY idx').all(sessionId) as Message[];
  const tags = sessionTags(db, sessionId);
  const fields: Record<string, unknown[]> = {};
  const items = db
    .prepare(
      `SELECT DISTINCT i.id, i.data_json, c.slug FROM item_sources so JOIN items i ON i.id = so.item_id JOIN collections c ON c.id = i.collection_id
     WHERE so.session_id = ? AND i.merged_into_id IS NULL`,
    )
    .all(sessionId) as { data_json: string; slug: string }[];
  for (const item of items) {
    for (const [key, value] of Object.entries(JSON.parse(item.data_json) as Record<string, unknown>)) {
      const name = `${item.slug}.${key}`;
      fields[name] ??= [];
      fields[name].push(value);
    }
  }
  return {
    id: sessionId,
    revision: s.current_revision,
    title: s.title ?? null,
    startedAt: s.started_at!,
    isExecution: s.is_execution === 1,
    messages,
    context: {
      prompts: messages.filter((m) => m.role === 'user').map((m) => m.content),
      responses: messages.filter((m) => m.role === 'assistant').map((m) => m.content),
      conversation: messages.map((m) => m.content).join('\n\n'),
      metadata: {
        title: s.title,
        status: s.status,
        source: s.source_slug,
        workspace: s.workspace_name,
        model: s.model,
        client_version: s.client_version,
        started_at: s.started_at,
        ended_at: s.ended_at,
        updated_at: s.updated_at,
        message_count: messages.length,
      },
      project: s.project_name ?? null,
      repository: s.repo_name ?? null,
      tags,
      fields,
    },
  };
}

export function selectSessions(db: Db, filter: SessionFilter): { id: string; revision: number }[] {
  const where = ['s.deleted_at IS NULL'];
  const args: string[] = [];
  const add = (sql: string, value: string) => {
    where.push(sql);
    args.push(value);
  };
  if (filter.sessionIds) add('s.id IN (SELECT value FROM json_each(?))', JSON.stringify(filter.sessionIds));
  if (filter.source) {
    add('s.source_id IN (SELECT id FROM sources WHERE slug = ? OR id = ?)', filter.source);
    args.push(filter.source);
  }
  if (filter.project) add("s.project_id IN (SELECT id FROM projects WHERE kind = 'project' AND name = ?)", filter.project);
  if (filter.repo) add("s.repo_id IN (SELECT id FROM projects WHERE kind = 'repo' AND name = ?)", filter.repo);
  if (filter.tag) add('s.id IN (SELECT session_id FROM session_tags WHERE tag = ?)', filter.tag);
  if (filter.status) add('s.status = ?', filter.status);
  // Compared as text with stored ISO timestamps, so both bounds take that form; a date-only end includes its day.
  const instant = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new AppError(422, `Invalid date: ${value}`);
    return date.toISOString();
  };
  if (filter.from) add('s.started_at >= ?', instant(filter.from));
  if (filter.to) add('s.started_at <= ?', instant(filter.to.length === 10 ? `${filter.to}T23:59:59.999Z` : filter.to));
  return db.prepare(`SELECT s.id, s.current_revision AS revision FROM sessions s WHERE ${where.join(' AND ')} ORDER BY s.started_at`).all(...args) as {
    id: string;
    revision: number;
  }[];
}
