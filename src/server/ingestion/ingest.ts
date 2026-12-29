import { canonicalJson, type ParsedSessionExport, sessionExportSchema } from '../../shared/session-export.js';
import { purgeAiCache } from '../anthropic/cache.js';
import { audit } from '../audit.js';
import { type Db, newId, now, sha256 } from '../db.js';
import { AppError } from '../errors.js';
import { enqueue, type Job } from '../jobs.js';
import { detachSources, indexSession, removeMessageDocs, setSourceTags } from './store.js';

export interface IngestActor {
  /** Audit actor: user id, 'token:<id>' or 'system'. */
  actor: string;
  /** Set for API pushes; the token's source is authoritative. */
  token?: { id: string; sourceId: string };
  idempotencyKey?: string;
  /** UI upload: successful events are recorded as 'manual_import'. */
  manual?: boolean;
  /** Set when automation produced the session, so the recursion guard carries over. */
  cause?: Job;
  /** Runs in the ingest transaction before anything is written, and not on a replay; throw to refuse. */
  check?: () => void;
  /** Runs in the ingest transaction when the session was stored or already identical; not on a replay. */
  onApplied?: (sessionId: string, revision: number) => void;
}

export interface IngestResult {
  status: 200 | 201 | 409;
  body: {
    session_id?: string;
    revision?: number;
    outcome?: 'created' | 'noop';
    message_count?: number;
    error?: string;
    current_revision?: number;
    expected_revision?: number;
  };
}

type Outcome = 'created' | 'noop' | 'conflict' | 'rejected' | 'manual_import';
type Message = ParsedSessionExport['messages'][number];
interface StoredMessage extends Message {
  id: string;
  revision: number;
}
interface SessionRow {
  id: string;
  current_revision: number;
  current_hash: string;
}

export function recordEvent(
  db: Db,
  tokenId: string | null,
  key: string | null,
  requestHash: string,
  sessionId: string | null,
  outcome: Outcome,
  response: unknown,
): void {
  db.prepare('INSERT INTO ingest_events (id, token_id, idempotency_key, request_hash, session_id, outcome, response_json, at) VALUES (?,?,?,?,?,?,?,?)').run(
    newId(),
    tokenId,
    key,
    requestHash,
    sessionId,
    outcome,
    JSON.stringify(response),
    now(),
  );
}

const iso = (value: string | null): string | null => (value === null ? null : new Date(value).toISOString());

function linkId(db: Db, kind: 'project' | 'repo' | 'workspace', name: string | null): string | null {
  if (name === null) return null;
  db.prepare('INSERT OR IGNORE INTO projects (id, kind, name) VALUES (?,?,?)').run(newId(), kind, name);
  return (db.prepare('SELECT id FROM projects WHERE kind = ? AND name = ?').get(kind, name) as { id: string }).id;
}

function sourceIdFor(db: Db, data: ParsedSessionExport, actor: IngestActor): string {
  if (actor.token) {
    const source = db.prepare('SELECT slug FROM sources WHERE id = ?').get(actor.token.sourceId) as { slug: string };
    if (source.slug !== data.source.id) throw new AppError(403, 'source.id does not match the token source');
    return actor.token.sourceId;
  }
  db.prepare('INSERT OR IGNORE INTO sources (id, slug, label, created_at) VALUES (?,?,?,?)').run(
    newId(),
    data.source.id,
    data.source.label || data.source.id,
    now(),
  );
  return (db.prepare('SELECT id FROM sources WHERE slug = ?').get(data.source.id) as { id: string }).id;
}

function apply(db: Db, data: ParsedSessionExport, requestHash: string, actor: IngestActor): IngestResult {
  const tokenId = actor.token?.id ?? null;
  const key = actor.idempotencyKey ?? null;
  if (tokenId && key) {
    const seen = db.prepare('SELECT request_hash, response_json FROM ingest_events WHERE token_id = ? AND idempotency_key = ?').get(tokenId, key) as
      | { request_hash: string; response_json: string }
      | undefined;
    if (seen) {
      if (seen.request_hash !== requestHash) {
        const result: IngestResult = { status: 409, body: { error: 'Idempotency-Key was already used with a different request' } };
        recordEvent(db, tokenId, null, requestHash, null, 'conflict', result);
        return result;
      }
      return JSON.parse(seen.response_json) as IngestResult;
    }
  }

  actor.check?.();
  const sourceId = sourceIdFor(db, data, actor);
  const input = data.session;
  const existing = db
    .prepare('SELECT id, current_revision, current_hash FROM sessions WHERE source_id = ? AND external_id = ?')
    .get(sourceId, input.external_id) as SessionRow | undefined;
  const current = existing?.current_revision ?? 0;

  // Failed outcomes are stored without the idempotency key, so a corrected retry is not blocked.
  const refuse = (outcome: 'conflict' | 'rejected', error: string, extra: IngestResult['body'] = {}): IngestResult => {
    const result: IngestResult = { status: 409, body: { error, current_revision: current, ...extra } };
    recordEvent(db, tokenId, null, requestHash, existing?.id ?? null, outcome, result);
    return result;
  };

  if (existing && input.revision < current) return refuse('conflict', 'Revision is older than the stored one');
  // An unknown session has current 0, which no base_revision matches.
  if (data.mode === 'patch' && input.revision > current && data.base_revision !== current) {
    return refuse('rejected', 'Base revision does not match; resend a full snapshot', { expected_revision: current });
  }

  const stored = existing
    ? (db
        .prepare(
          `SELECT m.id, m.idx AS "index", m.role, m.content, m.created_at, m.model, r.revision
           FROM messages m JOIN session_revisions r ON r.id = m.revision_id WHERE m.session_id = ? ORDER BY m.idx`,
        )
        .all(existing.id) as StoredMessage[])
    : [];
  const byIndex = new Map(stored.map((m) => [m.index, m]));
  const incoming = data.messages.map((m) => ({ ...m, created_at: iso(m.created_at) }));

  const merged = new Map<number, Message>();
  if (data.mode === 'patch') {
    for (const { index, role, content, created_at, model } of stored) merged.set(index, { index, role, content, created_at, model });
  }
  for (const m of incoming) merged.set(m.index, m);
  const messages = [...merged.values()].sort((a, b) => a.index - b.index);
  if (messages.some((m, i) => m.index !== i))
    return refuse('rejected', 'Patch leaves a gap in message indexes; resend a full snapshot', { expected_revision: current });

  const tags = [...new Set(input.tags)].sort();
  const state = {
    status: input.status,
    title: input.title,
    started_at: iso(input.started_at)!,
    ended_at: iso(input.ended_at),
    project: input.project,
    repo: input.repo,
    workspace: input.workspace,
    model: input.metadata.model,
    client_version: input.metadata.client_version,
  };
  const hash = sha256(canonicalJson({ session: { ...state, tags }, messages }));
  const successOutcome = (outcome: 'created' | 'noop'): Outcome => (outcome === 'created' && actor.manual ? 'manual_import' : outcome);

  if (existing && input.revision === current) {
    if (hash !== existing.current_hash) return refuse('conflict', 'Same revision with different content');
    const result: IngestResult = { status: 200, body: { session_id: existing.id, revision: current, outcome: 'noop', message_count: stored.length } };
    recordEvent(db, tokenId, key, requestHash, existing.id, successOutcome('noop'), result);
    actor.onApplied?.(existing.id, current);
    return result;
  }

  const sessionId = existing?.id ?? newId();
  const at = now();
  const columns = [
    state.status,
    state.title,
    linkId(db, 'project', state.project),
    linkId(db, 'repo', state.repo),
    linkId(db, 'workspace', state.workspace),
    state.model,
    state.client_version,
    state.started_at,
    state.ended_at,
    input.revision,
    hash,
    at,
  ];
  if (existing) {
    db.prepare(
      `UPDATE sessions SET status = ?, title = ?, project_id = ?, repo_id = ?, workspace_id = ?, model = ?, client_version = ?,
         started_at = ?, ended_at = ?, current_revision = ?, current_hash = ?, updated_at = ?, deleted_at = NULL WHERE id = ?`,
    ).run(...columns, sessionId);
  } else {
    db.prepare(
      `INSERT INTO sessions (status, title, project_id, repo_id, workspace_id, model, client_version, started_at, ended_at,
         current_revision, current_hash, updated_at, created_at, id, source_id, external_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(...columns, at, sessionId, sourceId, input.external_id);
  }

  const revisionId = newId();
  db.prepare('INSERT INTO session_revisions (id, session_id, revision, content_hash, mode, message_count, ingested_at) VALUES (?,?,?,?,?,?,?)').run(
    revisionId,
    sessionId,
    input.revision,
    hash,
    data.mode,
    messages.length,
    at,
  );

  const removed = stored.filter((m) => m.index >= messages.length).map((m) => m.id);
  const changedIds: string[] = [];
  const toIndex: { id: string; content: string }[] = [];
  const insert = db.prepare('INSERT INTO messages (id, session_id, revision_id, idx, role, content, created_at, model) VALUES (?,?,?,?,?,?,?,?)');
  const keepVersion = db.prepare('INSERT INTO message_versions (message_id, revision, content) VALUES (?,?,?)');
  const rewrite = db.prepare('UPDATE messages SET revision_id = ?, role = ?, content = ?, created_at = ?, model = ? WHERE id = ?');
  const touch = db.prepare('UPDATE messages SET role = ?, created_at = ?, model = ? WHERE id = ?');
  for (const m of incoming) {
    const old = byIndex.get(m.index);
    if (!old) {
      const id = newId();
      insert.run(id, sessionId, revisionId, m.index, m.role, m.content, m.created_at, m.model);
      toIndex.push({ id, content: m.content });
    } else if (old.content !== m.content) {
      keepVersion.run(old.id, old.revision, old.content);
      rewrite.run(revisionId, m.role, m.content, m.created_at, m.model, old.id);
      changedIds.push(old.id);
      toIndex.push({ id: old.id, content: m.content });
    } else {
      touch.run(m.role, m.created_at, m.model, old.id);
    }
  }
  if (removed.length > 0) {
    detachSources(db, removed, null);
    purgeAiCache(db, [sessionId]);
    db.prepare('DELETE FROM messages WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(removed));
  }
  removeMessageDocs(db, [...removed, ...changedIds]);
  const index = db.prepare("INSERT INTO search_fts (kind, ref_id, title, body) VALUES ('message', ?, '', ?)");
  for (const m of toIndex) index.run(m.id, m.content);

  setSourceTags(db, sessionId, tags);
  indexSession(db, sessionId);

  const result: IngestResult = { status: 201, body: { session_id: sessionId, revision: input.revision, outcome: 'created', message_count: messages.length } };
  recordEvent(db, tokenId, key, requestHash, sessionId, successOutcome('created'), result);
  actor.onApplied?.(sessionId, input.revision);
  if (actor.manual) audit(db, actor.actor, 'session.import', 'session', sessionId, { revision: input.revision });
  return result;
}

/**
 * The single ingestion path (API push, manual import, executions).
 * Throws ZodError / AppError for invalid input; conflicts are returned (status 409) so their event row is kept.
 */
export function ingestSession(db: Db, payload: unknown, actor: IngestActor): IngestResult {
  const data = sessionExportSchema.parse(payload);
  const raw = payload as { session: unknown; messages: unknown };
  const bodyHash = sha256(canonicalJson({ session: raw.session, messages: raw.messages }));
  if (data.content_hash && data.content_hash !== bodyHash) throw new AppError(422, 'content_hash does not match the request body');
  const requestHash = sha256(canonicalJson(payload));

  const result = db.transaction(() => apply(db, data, requestHash, actor)).immediate();

  const { session_id: sessionId, revision } = result.body;
  // Also run for no-ops: the dedupe key makes it harmless and repairs a crash between commit and enqueue.
  if (sessionId && revision) {
    enqueue(db, 'process_session', { sessionId, revision }, { dedupeKey: `process:${sessionId}:${revision}`, chain: actor.cause });
  }
  return result;
}
