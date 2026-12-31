import { type Context, Hono } from 'hono';
import { z } from 'zod';
import {
  collectionPatchSchema,
  collectionSchema,
  fieldSchema,
  type ItemQuery,
  itemCreateSchema,
  itemPatchSchema,
  itemQuerySchema,
  mergeSchema,
  slugSchema,
  statusSchema,
  viewSchema,
} from '../../shared/collections.js';
import { sessionFilterSchema } from '../../shared/rules.js';
import type { AiProvider } from '../ai.js';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { reprocess } from '../rules/engine.js';
import { removeDoc } from '../search.js';
import {
  createCollection,
  createItem,
  deleteItem,
  extractionSchema,
  findDuplicates,
  getCollection,
  getItem,
  groupItems,
  mergeItems,
  recomputeDedupeKeys,
  selectItems,
  toCsv,
  updateItem,
} from './service.js';
import { createFromTemplate, templates } from './templates.js';

export { seedWishlist } from './templates.js';

function parseFilters(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(422, 'filters is not valid JSON');
  }
}

/** Query string form: filters is a JSON array, reviewed is true|false. */
function itemQuery(c: Context): ItemQuery {
  const q = c.req.query();
  return itemQuerySchema.parse({
    ...q,
    filters: q.filters ? parseFilters(q.filters) : undefined,
    reviewed: q.reviewed === undefined ? undefined : q.reviewed === 'true' ? true : q.reviewed === 'false' ? false : q.reviewed,
    limit: q.limit ? Number(q.limit) : undefined,
    offset: q.offset ? Number(q.offset) : undefined,
  });
}

export function collectionModules(db: Db, ai: AiProvider): Module[] {
  // Keys written by an older version, or before the key fields changed, are brought up to date.
  db.transaction(() => {
    for (const { id } of db.prepare('SELECT id FROM collections').all() as { id: string }[]) recomputeDedupeKeys(db, getCollection(db, id));
  })();
  const app = new Hono<AuthEnv>();
  const actor = (c: Context<AuthEnv>) => `user:${c.get('userId')}`;
  const load = (c: Context<AuthEnv>) => getCollection(db, c.req.param('id')!);
  const touch = (id: string) => db.prepare('UPDATE collections SET updated_at = ? WHERE id = ?').run(now(), id);

  app.get('/', (c) => {
    const rows = db
      .prepare(
        `SELECT c.id, c.slug, c.name, c.description, c.is_template_seed AS isTemplateSeed,
         (SELECT COUNT(*) FROM items i WHERE i.collection_id = c.id AND i.merged_into_id IS NULL) AS itemCount,
         (SELECT COUNT(*) FROM items i WHERE i.collection_id = c.id AND i.merged_into_id IS NULL AND i.reviewed = 0) AS unreviewedCount
       FROM collections c ORDER BY c.name`,
      )
      .all();
    return c.json({ collections: rows });
  });
  app.get('/templates', (c) => c.json({ templates: Object.entries(templates).map(([id, t]) => ({ id, collection: t.collection })) }));
  app.post('/from-template', async (c) => {
    const body = z.object({ template: z.string(), slug: slugSchema.optional(), name: z.string().trim().min(1).max(100).optional() }).parse(await c.req.json());
    const { template, ...override } = body;
    return c.json(getCollection(db, createFromTemplate(db, template, c.get('userId'), override)), 201);
  });
  app.post('/', async (c) => {
    const input = collectionSchema.parse(await c.req.json());
    const id = createCollection(db, input);
    audit(db, c.get('userId'), 'collection.create', 'collection', id);
    return c.json(getCollection(db, id), 201);
  });
  app.get('/:id', (c) => {
    const collection = load(c);
    return c.json({ ...collection, extractionSchema: extractionSchema(collection) });
  });
  app.patch('/:id', async (c) => {
    const current = load(c);
    const next = { ...current, ...collectionPatchSchema.parse(await c.req.json()) };
    db.transaction(() => {
      db.prepare('UPDATE collections SET name = ?, description = ?, extraction_instructions = ?, dedupe_key_fields = ?, updated_at = ? WHERE id = ?').run(
        next.name,
        next.description ?? null,
        next.extractionInstructions ?? null,
        JSON.stringify(next.dedupeKeyFields),
        now(),
        current.id,
      );
      recomputeDedupeKeys(db, getCollection(db, current.id));
      audit(db, c.get('userId'), 'collection.update', 'collection', current.id);
    })();
    return c.json(getCollection(db, current.id));
  });
  app.delete('/:id', (c) => {
    const collection = load(c);
    db.transaction(() => {
      for (const { id } of db.prepare('SELECT id FROM items WHERE collection_id = ?').all(collection.id) as { id: string }[]) removeDoc(db, 'item', id);
      // Linked rules would fail on every session without their collection.
      db.prepare('UPDATE rules SET enabled = 0, updated_at = ? WHERE id IN (SELECT rule_id FROM collection_rules WHERE collection_id = ?)').run(
        now(),
        collection.id,
      );
      db.prepare('DELETE FROM collections WHERE id = ?').run(collection.id);
      audit(db, c.get('userId'), 'collection.delete', 'collection', collection.id, { slug: collection.slug });
    })();
    return c.json({ ok: true });
  });

  // Fields: replaced as one ordered list. A field's type cannot change.
  app.put('/:id/fields', async (c) => {
    const collection = load(c);
    const { fields } = z.object({ fields: z.array(fieldSchema).max(60) }).parse(await c.req.json());
    if (new Set(fields.map((f) => f.key)).size !== fields.length) throw new AppError(422, 'Field keys must be unique');
    for (const f of fields) {
      const old = collection.fields.find((o) => o.key === f.key);
      if (old && old.type !== f.type) throw new AppError(409, `Field "${f.key}" cannot change type; add a new field`);
    }
    db.transaction(() => {
      db.prepare('DELETE FROM collection_fields WHERE collection_id = ?').run(collection.id);
      const insert = db.prepare(
        'INSERT INTO collection_fields (id, collection_id, key, label, type, required, options_json, position) VALUES (?,?,?,?,?,?,?,?)',
      );
      for (const [i, f] of fields.entries()) {
        insert.run(
          collection.fields.find((o) => o.key === f.key)?.id ?? newId(),
          collection.id,
          f.key,
          f.label,
          f.type,
          f.required ? 1 : 0,
          f.options ? JSON.stringify(f.options) : null,
          i,
        );
      }
      touch(collection.id);
      audit(db, c.get('userId'), 'collection.fields', 'collection', collection.id);
    })();
    return c.json(getCollection(db, collection.id));
  });
  app.put('/:id/statuses', async (c) => {
    const collection = load(c);
    const { statuses } = z.object({ statuses: z.array(statusSchema).max(30) }).parse(await c.req.json());
    if (new Set(statuses.map((s) => s.key)).size !== statuses.length) throw new AppError(422, 'Status keys must be unique');
    db.transaction(() => {
      for (const old of collection.statuses)
        if (!statuses.some((s) => s.key === old.key)) db.prepare('DELETE FROM collection_statuses WHERE id = ?').run(old.id);
      const upsert = db.prepare(
        `INSERT INTO collection_statuses (id, collection_id, key, label, position, is_terminal) VALUES (?,?,?,?,?,?)
         ON CONFLICT (collection_id, key) DO UPDATE SET label = excluded.label, position = excluded.position, is_terminal = excluded.is_terminal`,
      );
      for (const [i, s] of statuses.entries()) upsert.run(newId(), collection.id, s.key, s.label, i, s.isTerminal ? 1 : 0);
      touch(collection.id);
      audit(db, c.get('userId'), 'collection.statuses', 'collection', collection.id);
    })();
    return c.json(getCollection(db, collection.id));
  });

  app.get('/:id/views', (c) => {
    const rows = db.prepare('SELECT id, name, layout, config_json FROM saved_views WHERE collection_id = ? ORDER BY name').all(load(c).id) as {
      id: string;
      name: string;
      layout: string;
      config_json: string;
    }[];
    return c.json({ views: rows.map(({ config_json, ...v }) => ({ ...v, config: JSON.parse(config_json) as unknown })) });
  });
  app.post('/:id/views', async (c) => {
    const collection = load(c);
    const view = viewSchema.parse(await c.req.json());
    const id = newId();
    db.prepare('INSERT INTO saved_views (id, collection_id, name, layout, config_json) VALUES (?,?,?,?,?)').run(
      id,
      collection.id,
      view.name,
      view.layout,
      JSON.stringify(view.config),
    );
    audit(db, c.get('userId'), 'view.create', 'saved_view', id, { collectionId: collection.id });
    return c.json({ id, ...view }, 201);
  });
  app.put('/:id/views/:viewId', async (c) => {
    const view = viewSchema.parse(await c.req.json());
    const id = c.req.param('viewId');
    const result = db
      .prepare('UPDATE saved_views SET name = ?, layout = ?, config_json = ? WHERE id = ? AND collection_id = ?')
      .run(view.name, view.layout, JSON.stringify(view.config), id, load(c).id);
    if (!result.changes) throw notFound('View');
    audit(db, c.get('userId'), 'view.update', 'saved_view', id);
    return c.json({ id, ...view });
  });
  app.delete('/:id/views/:viewId', (c) => {
    if (!db.prepare('DELETE FROM saved_views WHERE id = ? AND collection_id = ?').run(c.req.param('viewId'), load(c).id).changes) throw notFound('View');
    audit(db, c.get('userId'), 'view.delete', 'saved_view', c.req.param('viewId'));
    return c.json({ ok: true });
  });

  app.get('/:id/rules', (c) =>
    c.json({
      rules: db
        .prepare(
          'SELECT r.id, r.name, r.enabled, r.version FROM collection_rules cr JOIN rules r ON r.id = cr.rule_id WHERE cr.collection_id = ? ORDER BY r.name',
        )
        .all(load(c).id),
    }),
  );
  app.put('/:id/rules', async (c) => {
    const collection = load(c);
    const { ruleIds } = z.object({ ruleIds: z.array(z.string()).max(100) }).parse(await c.req.json());
    db.transaction(() => {
      db.prepare('DELETE FROM collection_rules WHERE collection_id = ?').run(collection.id);
      const insert = db.prepare('INSERT OR IGNORE INTO collection_rules (collection_id, rule_id) VALUES (?,?)');
      for (const ruleId of ruleIds) {
        if (!db.prepare('SELECT 1 FROM rules WHERE id = ?').get(ruleId)) throw notFound('Rule');
        insert.run(collection.id, ruleId);
      }
      audit(db, c.get('userId'), 'collection.rules', 'collection', collection.id, { ruleIds });
    })();
    return c.json({ ok: true });
  });
  app.post('/:id/reprocess', async (c) => {
    const collection = load(c);
    const body = z.object({ filter: sessionFilterSchema.default({}), dryRun: z.boolean().default(false) }).parse(await c.req.json());
    const ruleIds = (db.prepare('SELECT rule_id FROM collection_rules WHERE collection_id = ?').all(collection.id) as { rule_id: string }[]).map(
      (r) => r.rule_id,
    );
    return c.json(reprocess(db, ai, ruleIds, body.filter, body.dryRun));
  });

  app.get('/:id/items', (c) => {
    const collection = load(c);
    const query = itemQuery(c);
    const all = selectItems(db, collection, query);
    const items = all.slice(query.offset, query.offset + query.limit);
    return c.json({ total: all.length, items, ...(query.groupBy ? { groups: groupItems(items, query.groupBy) } : {}) });
  });
  app.post('/:id/items', async (c) => {
    const collection = load(c);
    const input = itemCreateSchema.parse(await c.req.json());
    const id = createItem(db, collection, input, actor(c));
    audit(db, c.get('userId'), 'item.create', 'item', id);
    return c.json(getItem(db, collection, id), 201);
  });
  app.get('/:id/duplicates', (c) => c.json({ groups: findDuplicates(db, load(c)) }));
  app.get('/:id/items/:itemId', (c) => {
    const collection = load(c);
    const item = getItem(db, collection, c.req.param('itemId'));
    const revisions = (
      db
        .prepare(
          'SELECT version, data_json, actor, change_summary AS summary, created_at AS createdAt FROM item_revisions WHERE item_id = ? ORDER BY version DESC',
        )
        .all(item.id) as { data_json: string }[]
    ).map(({ data_json, ...r }) => ({ ...r, snapshot: JSON.parse(data_json) as unknown }));
    const sources = db
      .prepare(
        `SELECT id, session_id AS sessionId, message_id AS messageId, role, rule_run_id AS ruleRunId, field_key AS fieldKey,
         char_start AS charStart, char_end AS charEnd, excerpt, source_deleted AS sourceDeleted, created_at AS createdAt
       FROM item_sources WHERE item_id = ? ORDER BY created_at`,
      )
      .all(item.id);
    return c.json({ item, revisions, sources });
  });
  app.patch('/:id/items/:itemId', async (c) => {
    const collection = load(c);
    const patch = itemPatchSchema.parse(await c.req.json());
    const item = updateItem(db, collection, c.req.param('itemId'), patch, actor(c));
    audit(db, c.get('userId'), 'item.update', 'item', item.id);
    return c.json(item);
  });
  app.post('/:id/items/:itemId/review', async (c) => {
    const { version } = z.object({ version: z.number().int().min(1) }).parse(await c.req.json());
    return c.json(updateItem(db, load(c), c.req.param('itemId'), { version, reviewed: true }, actor(c), 'marked reviewed'));
  });
  app.post('/:id/items/:itemId/merge', async (c) => {
    const collection = load(c);
    const { loserId, version } = mergeSchema.parse(await c.req.json());
    const item = mergeItems(db, collection, c.req.param('itemId'), loserId, actor(c), version);
    audit(db, c.get('userId'), 'item.merge', 'item', item.id, { loserId });
    return c.json(item);
  });
  app.delete('/:id/items/:itemId', (c) => {
    const itemId = c.req.param('itemId');
    deleteItem(db, load(c), itemId);
    audit(db, c.get('userId'), 'item.delete', 'item', itemId);
    return c.json({ ok: true });
  });

  app.get('/:id/export', (c) => {
    const collection = load(c);
    const format = z.enum(['csv', 'json']).default('json').parse(c.req.query('format'));
    const items = selectItems(db, collection, itemQuery(c));
    audit(db, c.get('userId'), 'collection.export', 'collection', collection.id, { format, count: items.length });
    c.header('Content-Disposition', `attachment; filename="${collection.slug}.${format}"`);
    if (format === 'json') return c.json({ collection, items });
    c.header('Content-Type', 'text/csv; charset=utf-8');
    return c.body(toCsv(collection, items));
  });

  return [{ path: 'collections', routes: app }];
}
