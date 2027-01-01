import { type ComposeLibrary, type ComposeResult, compose, evaluateCondition, withDefaults } from '../../shared/compose.js';
import type { Component, ComponentKind, ProtectedSpan, Variable } from '../../shared/prompts.js';
import { audit } from '../audit.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { indexDoc } from '../search.js';
import { carrySpans, normaliseSpans, touchesSpan } from './spans.js';

export interface PromptRow {
  id: string;
  title: string;
  category: string | null;
  favourite: number;
  current_version: number;
  is_template: number;
  created_at: string;
  updated_at: string;
}
interface VersionRow {
  id: string;
  prompt_id: string;
  version: number;
  body: string;
  protected_spans_json: string;
  variables_json: string;
  parent_version: number | null;
  change_summary: string | null;
  created_at: string;
}
export interface Version {
  version: number;
  body: string;
  protectedSpans: ProtectedSpan[];
  variables: Variable[];
  parentVersion: number | null;
  changeSummary: string | null;
  createdAt: string;
  components: Component[];
}
export interface SnippetRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  parameters_json: string;
  current_version: number;
  created_at: string;
  updated_at: string;
}

export const toSnippet = (r: SnippetRow) => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  body: r.body,
  parameters: JSON.parse(r.parameters_json) as Variable[],
  version: r.current_version,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function promptRow(db: Db, promptId: string): PromptRow {
  const row = db.prepare('SELECT * FROM prompts WHERE id = ?').get(promptId) as PromptRow | undefined;
  if (!row) throw notFound('Prompt');
  return row;
}

export const promptTags = (db: Db, promptId: string): string[] =>
  (db.prepare('SELECT tag FROM prompt_tags WHERE prompt_id = ? ORDER BY tag').all(promptId) as { tag: string }[]).map((r) => r.tag);

export const toPrompt = (db: Db, r: PromptRow) => ({
  id: r.id,
  title: r.title,
  category: r.category,
  favourite: r.favourite === 1,
  isTemplate: r.is_template === 1,
  currentVersion: r.current_version,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  tags: promptTags(db, r.id),
});

// ---- composition rows ----

interface ItemRow {
  id: string;
  parent_item_id: string | null;
  position: number;
  kind: ComponentKind;
  ref_id: string | null;
  inline_text: string | null;
  condition_expr: string | null;
  requires_item_id: string | null;
}

function loadComponents(db: Db, versionId: string): Component[] {
  const rows = db.prepare('SELECT * FROM prompt_composition_items WHERE prompt_version_id = ? ORDER BY position').all(versionId) as ItemRow[];
  const build = (parent: string | null): Component[] =>
    rows
      .filter((r) => r.parent_item_id === parent)
      .map((r) => {
        const out: Component = { id: r.id, kind: r.kind, refId: r.ref_id, requires: r.requires_item_id };
        if (r.kind === 'text') out.text = r.inline_text;
        if (r.kind === 'snippet') out.params = r.inline_text ? (JSON.parse(r.inline_text) as Record<string, string>) : {};
        if (r.kind === 'conditional') out.condition = r.condition_expr;
        if (r.kind === 'conditional' || r.kind === 'group') out.children = build(r.id);
        return out;
      });
  return build(null);
}

export function flatten(list: Component[]): Component[] {
  return list.flatMap((c) => [c, ...flatten(c.children ?? [])]);
}

/** Stores a composition, giving every row a fresh id and remapping `requires`. */
function saveComponents(db: Db, versionId: string, list: Component[]): void {
  const ids = new Map<string, string>();
  for (const c of flatten(list)) {
    if (ids.has(c.id)) throw new AppError(422, `Duplicate component id ${c.id}`);
    ids.set(c.id, newId());
  }
  const insert = db.prepare(
    `INSERT INTO prompt_composition_items (id, prompt_version_id, parent_item_id, position, kind, ref_id, inline_text, condition_expr)
     VALUES (?,?,?,?,?,?,?,?)`,
  );
  const walk = (items: Component[], parent: string | null) => {
    items.forEach((c, position) => {
      const inline = c.kind === 'text' ? (c.text ?? '') : c.kind === 'snippet' ? JSON.stringify(c.params ?? {}) : null;
      insert.run(ids.get(c.id)!, versionId, parent, position, c.kind, c.refId ?? null, inline, c.kind === 'conditional' ? (c.condition ?? '') : null);
      if (c.kind === 'conditional' || c.kind === 'group') walk(c.children ?? [], ids.get(c.id)!);
    });
  };
  walk(list, null);
  const link = db.prepare('UPDATE prompt_composition_items SET requires_item_id = ? WHERE id = ?');
  for (const c of flatten(list)) {
    if (!c.requires) continue;
    const target = ids.get(c.requires);
    if (!target || c.requires === c.id) throw new AppError(422, `Component ${c.id} requires an unknown component`);
    link.run(target, ids.get(c.id)!);
  }
}

export function getVersion(db: Db, promptId: string, version?: number): Version {
  const number = version ?? promptRow(db, promptId).current_version;
  const r = db.prepare('SELECT * FROM prompt_versions WHERE prompt_id = ? AND version = ?').get(promptId, number) as VersionRow | undefined;
  if (!r) throw notFound('Prompt version');
  return {
    version: r.version,
    body: r.body,
    protectedSpans: JSON.parse(r.protected_spans_json) as ProtectedSpan[],
    variables: JSON.parse(r.variables_json) as Variable[],
    parentVersion: r.parent_version,
    changeSummary: r.change_summary,
    createdAt: r.created_at,
    components: loadComponents(db, r.id),
  };
}

export function library(db: Db): ComposeLibrary {
  return {
    snippet(snippetId) {
      const row = db.prepare('SELECT * FROM snippets WHERE id = ?').get(snippetId) as SnippetRow | undefined;
      return row && toSnippet(row);
    },
    group(groupId) {
      const row = db.prepare('SELECT components_json FROM component_groups WHERE id = ?').get(groupId) as { components_json: string } | undefined;
      return row && (JSON.parse(row.components_json) as Component[]);
    },
    template(promptId) {
      const row = db.prepare('SELECT current_version FROM prompts WHERE id = ?').get(promptId) as { current_version: number } | undefined;
      if (!row) return undefined;
      const v = getVersion(db, promptId, row.current_version);
      return { body: v.body, components: v.components, variables: v.variables };
    },
  };
}

/** Rejects unknown references, bad conditions and template cycles (E21) before anything is stored. */
export function checkComposition(db: Db, promptId: string | null, list: Component[], editedGroup?: { id: string; components: Component[] }): void {
  const lib = library(db);
  // The deepest nesting each template or group passed at: checking it again no deeper adds nothing,
  // and repeated references would otherwise take exponential time.
  const passed = new Map<string, number>();
  const enter = (key: string, children: Component[], stack: string[]) => {
    if ((passed.get(key) ?? -1) >= stack.length) return;
    visit(children, [...stack, key]);
    passed.set(key, stack.length);
  };
  const visit = (items: Component[], stack: string[]) => {
    for (const c of flatten(items)) {
      if (c.kind === 'snippet' && !lib.snippet(c.refId ?? '')) throw new AppError(422, `Snippet ${c.refId ?? ''} not found`);
      if (c.kind === 'conditional') {
        const { error } = evaluateCondition(c.condition ?? '', {});
        if (error) throw new AppError(422, `Invalid condition: ${error}`);
      }
      if (c.kind === 'group' && !c.children?.length && c.refId) {
        // A group being edited is checked as it will be saved, not as it is stored.
        const children = c.refId === editedGroup?.id ? editedGroup.components : lib.group(c.refId);
        if (!children) throw new AppError(422, 'Component group not found');
        if (stack.includes(`group:${c.refId}`)) throw new AppError(422, 'Component groups form a cycle');
        enter(`group:${c.refId}`, children, stack);
      }
      if (c.kind === 'template') {
        const ref = c.refId ?? '';
        if (ref === promptId || stack.includes(ref)) throw new AppError(422, 'Templates form a cycle');
        const template = lib.template(ref);
        if (!template) throw new AppError(422, `Template ${ref} not found`);
        if (stack.length >= 10) throw new AppError(422, 'Templates are nested too deeply');
        enter(ref, template.components ?? [], stack);
      }
    }
  };
  visit(list, []);
}

/**
 * Assembles a prompt version with variable values. `errors` is non-empty when assembly is blocked
 * (E20), including when protected text would be missing from the result.
 */
export function assembleVersion(
  db: Db,
  promptId: string,
  version: number | undefined,
  variables: Record<string, string> = {},
): ComposeResult & { version: number; protectedTexts: string[] } {
  const v = getVersion(db, promptId, version);
  const list: Component[] = v.components.length ? v.components : [{ id: 'body', kind: 'text', text: v.body }];
  const result = compose(list, variables, library(db), v.variables);
  const scope = withDefaults(variables, v.variables);
  const protectedTexts = v.protectedSpans.map((s) =>
    v.body.slice(s.start, s.end).replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (token, name: string) => (Object.hasOwn(scope, name) ? scope[name]! : token)),
  );
  for (const text of protectedTexts) {
    if (!result.text.includes(text))
      result.errors.push({ componentId: null, message: `Protected text is missing from the assembled prompt: ${text.slice(0, 80)}` });
  }
  return { ...result, version: v.version, protectedTexts };
}

interface NewVersion {
  body?: string;
  components?: Component[];
  variables?: Variable[];
  protectedSpans?: ProtectedSpan[];
  changeSummary?: string | null;
  /** Spans of the base version the user explicitly unlocks. */
  unlock?: { start: number; end: number }[];
  /** Internal (duplicate, rollback): stored composed body to keep instead of assembling again. */
  snapshotBody?: string;
}

export function indexPrompt(db: Db, promptId: string): void {
  const p = promptRow(db, promptId);
  const v = getVersion(db, promptId, p.current_version);
  indexDoc(db, 'prompt', promptId, p.title, [v.body, p.category ?? '', ...promptTags(db, promptId)].join('\n'));
}

export function insertVersionRow(
  db: Db,
  promptId: string,
  v: {
    version: number;
    body: string;
    protectedSpans: ProtectedSpan[];
    variables: Variable[];
    parentVersion: number | null;
    changeSummary: string | null;
    components: Component[];
    createdAt?: string;
  },
): void {
  const versionId = newId();
  db.prepare(
    `INSERT INTO prompt_versions (id, prompt_id, version, body, protected_spans_json, variables_json, parent_version, change_summary, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(
    versionId,
    promptId,
    v.version,
    v.body,
    JSON.stringify(v.protectedSpans),
    JSON.stringify(v.variables),
    v.parentVersion,
    v.changeSummary,
    v.createdAt ?? now(),
  );
  saveComponents(db, versionId, v.components);
}

/** Text stored as the body of a composed version: assembled with variable defaults only. */
function snapshot(db: Db, components: Component[], variables: Variable[]): string {
  return compose(components, {}, library(db), variables).text;
}

export function createPrompt(
  db: Db,
  actor: string,
  input: NewVersion & { title: string; category?: string | null; tags?: string[]; favourite?: boolean; isTemplate?: boolean },
): string {
  return db.transaction(() => {
    const promptId = newId();
    const at = now();
    const components = input.components ?? [];
    const variables = input.variables ?? [];
    checkComposition(db, promptId, components);
    const text = components.length ? (input.snapshotBody ?? snapshot(db, components, variables)) : (input.body ?? '');
    db.prepare('INSERT INTO prompts (id, title, category, favourite, is_template, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(
      promptId,
      input.title,
      input.category || null,
      input.favourite ? 1 : 0,
      input.isTemplate ? 1 : 0,
      at,
      at,
    );
    setTags(db, promptId, input.tags ?? []);
    insertVersionRow(db, promptId, {
      version: 1,
      body: text,
      protectedSpans: normaliseSpans(text, input.protectedSpans ?? []),
      variables,
      parentVersion: null,
      changeSummary: input.changeSummary ?? 'Created',
      components,
    });
    indexPrompt(db, promptId);
    audit(db, actor, 'prompt.create', 'prompt', promptId);
    return promptId;
  })();
}

export function setTags(db: Db, promptId: string, tags: string[]): void {
  db.prepare('DELETE FROM prompt_tags WHERE prompt_id = ?').run(promptId);
  const insert = db.prepare('INSERT OR IGNORE INTO prompt_tags (prompt_id, tag) VALUES (?,?)');
  for (const tag of tags) insert.run(promptId, tag);
}

/** Rejects a stale base version: offsets and unlocks refer to the version the client saw. */
export function requireCurrent(db: Db, promptId: string, version: number): Version {
  const p = promptRow(db, promptId);
  if (p.current_version !== version) throw new AppError(409, 'The prompt changed since you loaded it', { currentVersion: p.current_version });
  return getVersion(db, promptId, version);
}

/** The only way a new version of an existing prompt is made: protected text is enforced here. */
export function saveVersion(db: Db, actor: string, promptId: string, baseVersion: number, input: NewVersion, action = 'prompt.update'): Version {
  return db.transaction(() => {
    const base = requireCurrent(db, promptId, baseVersion);
    const components = input.components ?? (input.body === undefined ? base.components : []);
    // A composed prompt only changes through its composition, never by editing the snapshot text.
    if (base.components.length && input.components === undefined && input.body !== undefined && input.body !== base.body) {
      throw new AppError(409, 'This prompt is composed; edit its components instead');
    }
    const variables = input.variables ?? base.variables;
    checkComposition(db, promptId, components);
    // Re-assemble only when the composition or its variables change, so locking text never rewrites it.
    const reassemble = components.length > 0 && (input.components !== undefined || input.variables !== undefined);
    const text = input.snapshotBody ?? (reassemble ? snapshot(db, components, variables) : (input.body ?? base.body));

    const unlocked = input.unlock ?? [];
    const kept = base.protectedSpans.filter((s) => !touchesSpan(unlocked, s.start, s.end));
    const dropped = base.protectedSpans.filter((s) => touchesSpan(unlocked, s.start, s.end));
    const spans = carrySpans(base.body, kept, text, input.protectedSpans);
    insertVersionRow(db, promptId, {
      version: base.version + 1,
      body: text,
      protectedSpans: spans,
      variables,
      parentVersion: base.version,
      changeSummary: input.changeSummary ?? null,
      components,
    });
    db.prepare('UPDATE prompts SET current_version = ?, updated_at = ? WHERE id = ?').run(base.version + 1, now(), promptId);
    indexPrompt(db, promptId);
    if (dropped.length) {
      audit(db, actor, 'prompt.unlock', 'prompt', promptId, {
        fromVersion: base.version,
        spans: dropped.map((s) => ({ ...s, text: base.body.slice(s.start, s.end) })),
      });
    }
    audit(db, actor, action, 'prompt', promptId, { version: base.version + 1 });
    return getVersion(db, promptId, base.version + 1);
  })();
}

/** Where a snippet or prompt is used by the current version of another prompt. */
export function usedBy(db: Db, refId: string): { id: string; title: string }[] {
  return db
    .prepare(
      `SELECT DISTINCT p.id, p.title FROM prompts p JOIN prompt_versions v ON v.prompt_id = p.id AND v.version = p.current_version
     LEFT JOIN prompt_composition_items i ON i.prompt_version_id = v.id
     WHERE p.id <> ? AND (i.ref_id = ? OR instr(v.body, ?) > 0 OR instr(COALESCE(i.inline_text, ''), ?) > 0)`,
    )
    .all(refId, refId, `{{snippet:${refId}}}`, `{{snippet:${refId}}}`) as { id: string; title: string }[];
}

/** Rules, pipelines and component groups that would fail or silently skip a step without this snippet or prompt. */
export function assertNotReferenced(db: Db, refId: string, what: 'Snippet' | 'Prompt'): void {
  const users = db
    .prepare(
      `SELECT 'rule' AS kind, r.name FROM rules r JOIN rule_actions a ON a.rule_id = r.id WHERE instr(a.config_json, @ref) > 0
       UNION SELECT 'pipeline', p.name FROM pipelines p JOIN pipeline_steps s ON s.pipeline_id = p.id WHERE instr(s.config_json, @ref) > 0
       UNION SELECT 'group', g.title FROM component_groups g WHERE instr(g.components_json, @ref) > 0`,
    )
    .all({ ref: `"${refId}"` }) as { kind: string; name: string }[];
  if (users.length) throw new AppError(409, `${what} is used by ${users.map((u) => `${u.kind} "${u.name}"`).join(', ')}`, { references: users });
}
