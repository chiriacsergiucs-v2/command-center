import { z } from 'zod';
import type { Component, ProtectedSpan } from '../../shared/prompts.js';
import { audit } from '../audit.js';
import { type Db, newId, now } from '../db.js';
import { AppError } from '../errors.js';
import * as s from './schemas.js';
import { createSnippet } from './snippets.js';
import { normaliseSpans } from './spans.js';
import { flatten, getVersion, indexPrompt, insertVersionRow, library, promptRow, promptTags, type SnippetRow, setTags, toSnippet } from './store.js';

const SCHEMA = 'prompt-export/v1';

export const exportFile = z.object({
  schema: z.literal(SCHEMA),
  snippets: z.array(z.object({ id: s.id, kind: s.snippetKind, title: s.title, body: s.body, parameters: s.variables })).max(2000),
  prompts: z
    .array(
      z.object({
        id: s.id,
        title: s.title,
        category: s.category,
        favourite: z.boolean(),
        isTemplate: z.boolean(),
        tags: s.tags,
        currentVersion: z.number().int().min(1),
        versions: z
          .array(
            z.object({
              version: z.number().int().min(1),
              body: s.body,
              protectedSpans: s.spans,
              variables: s.variables,
              parentVersion: z.number().int().nullable(),
              changeSummary: z.string().max(500).nullable(),
              createdAt: z.string().max(40),
              components: s.components,
            }),
          )
          .min(1)
          .max(1000),
      }),
    )
    .max(1000),
});
type ExportFile = z.infer<typeof exportFile>;

const snippetRefs = (text: string) => [...text.matchAll(/\{\{snippet:([A-Za-z0-9_-]{1,64})\}\}/g)].map((m) => m[1]!);

/** A group inlined twice must not repeat its component ids in the file. */
function freshIds(list: Component[]): Component[] {
  const ids = new Map(flatten(list).map((c) => [c.id, newId()]));
  const copy = (items: Component[]): Component[] =>
    items.map((c) => ({
      ...c,
      id: ids.get(c.id)!,
      ...(c.requires ? { requires: ids.get(c.requires) ?? c.requires } : {}),
      ...(c.children ? { children: copy(c.children) } : {}),
    }));
  return copy(list);
}

/** Exports the chosen prompts (all when none given) with every snippet and nested prompt they refer to. */
export function exportPrompts(db: Db, ids?: string[]): ExportFile {
  const queue = ids?.length ? [...ids] : (db.prepare('SELECT id FROM prompts ORDER BY created_at').all() as { id: string }[]).map((r) => r.id);
  const prompts: ExportFile['prompts'] = [];
  const snippetIds = new Set<string>();
  const seen = new Set<string>();
  const lib = library(db);
  const collect = (list: Component[], depth: number) => {
    for (const c of flatten(list)) {
      if (c.kind === 'snippet' && c.refId) snippetIds.add(c.refId);
      if (c.kind === 'template' && c.refId) queue.push(c.refId);
      // Referenced groups are inlined so the file is self-contained.
      if (c.kind === 'group' && !c.children?.length && c.refId && depth < 10) {
        c.children = freshIds(lib.group(c.refId) ?? []);
        collect(c.children, depth + 1);
      }
      for (const ref of snippetRefs(c.text ?? '')) snippetIds.add(ref);
    }
  };
  while (queue.length) {
    const promptId = queue.shift()!;
    if (seen.has(promptId)) continue;
    seen.add(promptId);
    // An old version may still nest a template deleted since: the rest of the library exports anyway.
    if (!ids?.includes(promptId) && !db.prepare('SELECT 1 FROM prompts WHERE id = ?').get(promptId)) continue;
    const p = promptRow(db, promptId);
    const numbers = (db.prepare('SELECT version FROM prompt_versions WHERE prompt_id = ? ORDER BY version').all(promptId) as { version: number }[]).map(
      (r) => r.version,
    );
    const versions = numbers.map((n) => {
      const v = getVersion(db, promptId, n);
      collect(v.components, 0);
      for (const ref of snippetRefs(v.body)) snippetIds.add(ref);
      return v;
    });
    prompts.push({
      id: p.id,
      title: p.title,
      category: p.category,
      favourite: p.favourite === 1,
      isTemplate: p.is_template === 1,
      tags: promptTags(db, p.id),
      currentVersion: p.current_version,
      versions,
    });
  }
  const snippets = [...snippetIds].flatMap((snippetId) => {
    const row = db.prepare('SELECT * FROM snippets WHERE id = ?').get(snippetId) as SnippetRow | undefined;
    if (!row) return [];
    const { id, kind, title, body, parameters } = toSnippet(row);
    return [{ id, kind: kind as ExportFile['snippets'][number]['kind'], title, body, parameters }];
  });
  return { schema: SCHEMA, snippets, prompts };
}

/** Replaces snippet ids inside body text, shifting protected offsets when the length changes. */
function remapBody(body: string, spans: ProtectedSpan[], ids: Map<string, string>) {
  const edits: { end: number; delta: number }[] = [];
  const text = body.replace(/\{\{snippet:([A-Za-z0-9_-]{1,64})\}\}/g, (token, ref: string, at: number) => {
    const next = `{{snippet:${ids.get(ref) ?? ref}}}`;
    edits.push({ end: at + token.length, delta: next.length - token.length });
    return next;
  });
  const shift = (offset: number) => offset + edits.filter((e) => e.end <= offset).reduce((sum, e) => sum + e.delta, 0);
  return { body: text, spans: spans.map((p) => ({ ...p, start: shift(p.start), end: shift(p.end) })) };
}

export function importPrompts(db: Db, actor: string, file: ExportFile): string[] {
  return db.transaction(() => {
    const snippetIds = new Map<string, string>();
    for (const snippet of file.snippets) {
      const existing = db.prepare('SELECT * FROM snippets WHERE id = ?').get(snippet.id) as SnippetRow | undefined;
      const same = existing && existing.body === snippet.body && existing.parameters_json === JSON.stringify(snippet.parameters);
      const target = existing && !same ? newId() : snippet.id;
      if (!same) createSnippet(db, actor, snippet, target);
      snippetIds.set(snippet.id, target);
    }
    const promptIds = new Map(file.prompts.map((p) => [p.id, newId()]));
    const remap = (list: Component[]): Component[] =>
      list.map((c) => {
        const out: Component = { ...c, children: c.children && remap(c.children) };
        if (c.kind === 'snippet') out.refId = snippetIds.get(c.refId ?? '') ?? c.refId;
        if (c.kind === 'template') out.refId = promptIds.get(c.refId ?? '') ?? c.refId;
        if (c.kind === 'group') out.refId = null;
        if (c.kind === 'text') out.text = remapBody(c.text ?? '', [], snippetIds).body;
        return out;
      });
    for (const prompt of file.prompts) {
      const promptId = promptIds.get(prompt.id)!;
      if (!prompt.versions.some((v) => v.version === prompt.currentVersion)) throw new AppError(422, `${prompt.title}: current version is missing`);
      db.prepare('INSERT INTO prompts (id, title, category, favourite, current_version, is_template, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)').run(
        promptId,
        prompt.title,
        prompt.category,
        prompt.favourite ? 1 : 0,
        prompt.currentVersion,
        prompt.isTemplate ? 1 : 0,
        now(),
        now(),
      );
      setTags(db, promptId, prompt.tags);
      for (const v of prompt.versions) {
        const next = remapBody(v.body, v.protectedSpans, snippetIds);
        insertVersionRow(db, promptId, { ...v, body: next.body, protectedSpans: normaliseSpans(next.body, next.spans), components: remap(v.components) });
      }
    }
    // References and cycles are checked once everything exists.
    const lib = library(db);
    // As in checkComposition: once per template and depth, or repeated references take exponential time.
    const passed = new Map<string, number>();
    const visit = (promptId: string, stack: string[]) => {
      if (stack.includes(promptId) || stack.length > 10) throw new AppError(422, 'Imported templates form a cycle');
      if ((passed.get(promptId) ?? -1) >= stack.length) return;
      const template = lib.template(promptId);
      if (!template) throw new AppError(422, 'Imported file refers to a missing template');
      for (const c of flatten(template.components ?? [])) {
        if (c.kind === 'template') visit(c.refId ?? '', [...stack, promptId]);
        if (c.kind === 'snippet' && !lib.snippet(c.refId ?? '')) throw new AppError(422, 'Imported file refers to a missing snippet');
      }
      passed.set(promptId, stack.length);
    };
    for (const promptId of promptIds.values()) {
      visit(promptId, []);
      indexPrompt(db, promptId);
      audit(db, actor, 'prompt.import', 'prompt', promptId);
    }
    return [...promptIds.values()];
  })();
}
