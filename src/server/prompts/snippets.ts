import { Hono } from 'hono';
import { z } from 'zod';
import type { SnippetKind, Variable } from '../../shared/prompts.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { ftsQuery, indexDoc, removeDoc } from '../search.js';
import * as s from './schemas.js';
import { assertNotReferenced, checkComposition, flatten, type SnippetRow, toSnippet, usedBy } from './store.js';

export interface SnippetInput {
  kind: SnippetKind;
  title: string;
  body: string;
  parameters: Variable[];
}

const fields = z.object({ kind: s.snippetKind, title: s.title, body: s.body, parameters: s.variables.default([]) });

export function createSnippet(db: Db, actor: string, input: SnippetInput, snippetId = newId()): string {
  db.transaction(() => {
    const at = now();
    const parameters = JSON.stringify(input.parameters);
    db.prepare('INSERT INTO snippets (id, kind, title, body, parameters_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(
      snippetId,
      input.kind,
      input.title,
      input.body,
      parameters,
      at,
      at,
    );
    db.prepare('INSERT INTO snippet_versions (snippet_id, version, body, parameters_json, created_at) VALUES (?,1,?,?,?)').run(
      snippetId,
      input.body,
      parameters,
      at,
    );
    indexDoc(db, 'snippet', snippetId, input.title, input.body);
    audit(db, actor, 'snippet.create', 'snippet', snippetId);
  })();
  return snippetId;
}

function row(db: Db, snippetId: string): SnippetRow {
  const found = db.prepare('SELECT * FROM snippets WHERE id = ?').get(snippetId) as SnippetRow | undefined;
  if (!found) throw notFound('Snippet');
  return found;
}

function update(db: Db, actor: string, snippetId: string, input: SnippetInput): void {
  db.transaction(() => {
    const before = row(db, snippetId);
    const parameters = JSON.stringify(input.parameters);
    const changed = before.body !== input.body || before.parameters_json !== parameters;
    const version = before.current_version + (changed ? 1 : 0);
    db.prepare('UPDATE snippets SET kind = ?, title = ?, body = ?, parameters_json = ?, current_version = ?, updated_at = ? WHERE id = ?').run(
      input.kind,
      input.title,
      input.body,
      parameters,
      version,
      now(),
      snippetId,
    );
    if (changed) {
      db.prepare('INSERT INTO snippet_versions (snippet_id, version, body, parameters_json, created_at) VALUES (?,?,?,?,?)').run(
        snippetId,
        version,
        input.body,
        parameters,
        now(),
      );
    }
    indexDoc(db, 'snippet', snippetId, input.title, input.body);
    audit(db, actor, 'snippet.update', 'snippet', snippetId, { version });
  })();
}

export function snippetRoutes(db: Db) {
  const app = new Hono<AuthEnv>();

  app.get('/', (c) => {
    const kind = c.req.query('kind');
    const match = ftsQuery(c.req.query('q') ?? '');
    const rows = db
      .prepare(
        `SELECT * FROM snippets WHERE (@kind IS NULL OR kind = @kind)
       ${match ? "AND id IN (SELECT ref_id FROM search_fts WHERE kind = 'snippet' AND search_fts MATCH @match)" : ''}
       ORDER BY kind, title`,
      )
      .all({ kind: kind || null, ...(match ? { match } : {}) }) as SnippetRow[];
    return c.json({ snippets: rows.map(toSnippet) });
  });

  app.post('/', async (c) => {
    const snippetId = createSnippet(db, c.get('userId'), fields.parse(await c.req.json()));
    return c.json({ snippet: toSnippet(row(db, snippetId)) }, 201);
  });

  app.get('/:id', (c) => c.json({ snippet: toSnippet(row(db, c.req.param('id'))), usedBy: usedBy(db, c.req.param('id')) }));

  app.put('/:id', async (c) => {
    update(db, c.get('userId'), c.req.param('id'), fields.parse(await c.req.json()));
    return c.json({ snippet: toSnippet(row(db, c.req.param('id'))) });
  });

  app.get('/:id/versions', (c) => {
    row(db, c.req.param('id'));
    const rows = db
      .prepare('SELECT version, body, parameters_json, created_at FROM snippet_versions WHERE snippet_id = ? ORDER BY version DESC')
      .all(c.req.param('id')) as { version: number; body: string; parameters_json: string; created_at: string }[];
    return c.json({
      versions: rows.map((r) => ({ version: r.version, body: r.body, parameters: JSON.parse(r.parameters_json) as Variable[], createdAt: r.created_at })),
    });
  });

  app.post('/:id/rollback', async (c) => {
    const { version } = z.object({ version: z.number().int().min(1) }).parse(await c.req.json());
    const current = row(db, c.req.param('id'));
    const old = db.prepare('SELECT body, parameters_json FROM snippet_versions WHERE snippet_id = ? AND version = ?').get(current.id, version) as
      | { body: string; parameters_json: string }
      | undefined;
    if (!old) throw notFound('Snippet version');
    update(db, c.get('userId'), current.id, {
      kind: current.kind as SnippetKind,
      title: current.title,
      body: old.body,
      parameters: JSON.parse(old.parameters_json) as Variable[],
    });
    return c.json({ snippet: toSnippet(row(db, current.id)) });
  });

  app.delete('/:id', (c) => {
    const snippetId = c.req.param('id');
    row(db, snippetId);
    const users = usedBy(db, snippetId);
    if (users.length) throw new AppError(409, 'Snippet is used by prompts', { usedBy: users });
    db.transaction(() => {
      assertNotReferenced(db, snippetId, 'Snippet');
      db.prepare('DELETE FROM snippets WHERE id = ?').run(snippetId);
      removeDoc(db, 'snippet', snippetId);
      audit(db, c.get('userId'), 'snippet.delete', 'snippet', snippetId);
    })();
    return c.json({ ok: true });
  });

  return app;
}

export function groupRoutes(db: Db) {
  const app = new Hono<AuthEnv>();
  const input = z.object({ title: s.title, components: s.components });
  interface Row {
    id: string;
    title: string;
    components_json: string;
    created_at: string;
    updated_at: string;
  }
  const toGroup = (r: Row) => ({
    id: r.id,
    title: r.title,
    components: JSON.parse(r.components_json) as unknown,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });
  const get = (groupId: string) => {
    const found = db.prepare('SELECT * FROM component_groups WHERE id = ?').get(groupId) as Row | undefined;
    if (!found) throw notFound('Component group');
    return toGroup(found);
  };
  const validate = async (json: unknown, groupId?: string) => {
    const data = input.parse(json);
    checkComposition(db, null, data.components, groupId ? { id: groupId, components: data.components } : undefined);
    const ids = flatten(data.components).map((c) => c.id);
    if (new Set(ids).size !== ids.length) throw new AppError(422, 'Component ids must be unique');
    return data;
  };

  app.get('/', (c) => c.json({ groups: (db.prepare('SELECT * FROM component_groups ORDER BY title').all() as Row[]).map(toGroup) }));
  app.get('/:id', (c) => c.json({ group: get(c.req.param('id')) }));
  app.post('/', async (c) => {
    const data = await validate(await c.req.json());
    const groupId = newId();
    db.prepare('INSERT INTO component_groups (id, title, components_json, created_at, updated_at) VALUES (?,?,?,?,?)').run(
      groupId,
      data.title,
      JSON.stringify(data.components),
      now(),
      now(),
    );
    audit(db, c.get('userId'), 'component_group.create', 'component_group', groupId);
    return c.json({ group: get(groupId) }, 201);
  });
  app.put('/:id', async (c) => {
    const data = await validate(await c.req.json(), c.req.param('id'));
    get(c.req.param('id'));
    db.prepare('UPDATE component_groups SET title = ?, components_json = ?, updated_at = ? WHERE id = ?').run(
      data.title,
      JSON.stringify(data.components),
      now(),
      c.req.param('id'),
    );
    audit(db, c.get('userId'), 'component_group.update', 'component_group', c.req.param('id'));
    return c.json({ group: get(c.req.param('id')) });
  });
  app.delete('/:id', (c) => {
    get(c.req.param('id'));
    // Compositions hold a copy of the group; only an empty reference still depends on the original.
    const referenced = db
      .prepare(
        `SELECT 1 FROM prompt_composition_items i WHERE i.kind = 'group' AND i.ref_id = ?
       AND NOT EXISTS (SELECT 1 FROM prompt_composition_items child WHERE child.parent_item_id = i.id)`,
      )
      .get(c.req.param('id'));
    if (referenced) throw new AppError(409, 'Component group is used by prompts');
    db.prepare('DELETE FROM component_groups WHERE id = ?').run(c.req.param('id'));
    audit(db, c.get('userId'), 'component_group.delete', 'component_group', c.req.param('id'));
    return c.json({ ok: true });
  });

  return app;
}
