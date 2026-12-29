import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { itemCreateSchema, itemPatchSchema } from '../../shared/collections.js';
import { type PublishedValue, publishFieldsSchema } from '../../shared/publish.js';
import { canonicalJson } from '../../shared/session-export.js';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { addSource, createItem, findByDedupe, getCollection, getItem, statusId, updateFromFinding, validateData } from '../collections/service.js';
import { type Db, now, sha256 } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { recordEvent } from '../ingestion/ingest.js';
import { handlePush } from '../ingestion/ingest-routes.js';
import { type ApiToken, idempotencyKey, type tokenAuth } from '../ingestion/token-auth.js';
import { listPublishFields, savePublishFields, validatePublished } from './fields.js';

export { seedPublishFields } from './fields.js';

const publishBody = z.object({ fields_version: z.string().max(64).optional(), fields: z.unknown() });
/** `external_id` of a published session of this token's source, to link the item to it. */
const link = { session: z.string().min(1).max(200).optional() };
const createBody = itemCreateSchema.extend(link);
const updateBody = itemPatchSchema.pick({ data: true, status: true }).extend(link);

export function publishModules(db: Db, authenticate: ReturnType<typeof tokenAuth>): Module[] {
  const settings = new Hono<AuthEnv>();
  settings.get('/', (c) => c.json(listPublishFields(db)));
  settings.put('/', async (c) => {
    const { fields } = publishFieldsSchema.parse(await c.req.json());
    db.transaction(() => {
      savePublishFields(db, fields);
      audit(db, c.get('userId'), 'publish.fields_update', 'publish_fields', undefined, { keys: fields.map((f) => f.key) });
    })();
    return c.json(listPublishFields(db));
  });

  const publish = new Hono<AuthEnv>();
  publish.get('/fields', (c) => {
    authenticate(c);
    const list = listPublishFields(db);
    c.header('ETag', `"${list.version}"`);
    return c.json(list);
  });
  publish.post('/sessions', (c) => {
    const token = authenticate(c);
    return handlePush(db, c, token, (payload) => {
      let version = '';
      let values: PublishedValue[] = [];
      return {
        check: () => {
          const body = publishBody.parse(payload);
          const list = listPublishFields(db);
          version = list.version;
          // Sending the current version shows the client fetched the list as it is now.
          if (body.fields_version !== version) {
            throw new AppError(409, 'fields_version is missing or out of date: fetch the field list, read it and resend', { fields_version: version });
          }
          values = validatePublished(list.fields, body.fields);
        },
        onApplied: (sessionId, revision) => {
          db.prepare(
            `INSERT INTO session_published (session_id, revision, fields_version, fields_json, published_at) VALUES (?,?,?,?,?)
             ON CONFLICT (session_id) DO UPDATE SET revision = excluded.revision, fields_version = excluded.fields_version,
               fields_json = excluded.fields_json, published_at = excluded.published_at`,
          ).run(sessionId, revision, version, JSON.stringify(values), now());
          audit(db, `token:${token.id}`, 'session.publish', 'session', sessionId, { revision, fields: values.map((v) => v.key) });
        },
      };
    });
  });

  const collections = new Hono<AuthEnv>();

  const itemToken = (c: Context): ApiToken => {
    const token = authenticate(c);
    if (!token.canWriteItems) throw new AppError(403, 'This token may not write items. Create a token with item writing allowed.');
    return token;
  };

  const linkSession = (token: ApiToken, itemId: string, externalId: string | undefined, role: 'origin' | 'update') => {
    if (externalId === undefined) return;
    const session = db.prepare('SELECT id FROM sessions WHERE source_id = ? AND external_id = ?').get(token.sourceId, externalId) as { id: string } | undefined;
    if (!session) throw notFound('Session');
    if (!db.prepare('SELECT 1 FROM item_sources WHERE item_id = ? AND session_id = ?').get(itemId, session.id)) {
      addSource(db, itemId, { sessionId: session.id, role });
    }
  };

  /** Runs one item write once per Idempotency-Key, in one transaction. */
  const once = async (c: Context<AuthEnv>, token: ApiToken, write: (payload: unknown) => { status: 200 | 201; body: object }) => {
    const key = idempotencyKey(c);
    const payload: unknown = await c.req.json();
    const requestHash = sha256(canonicalJson({ method: c.req.method, path: c.req.path, payload }));
    const result = db
      .transaction(() => {
        if (key) {
          const seen = db.prepare('SELECT request_hash, response_json FROM ingest_events WHERE token_id = ? AND idempotency_key = ?').get(token.id, key) as
            | { request_hash: string; response_json: string }
            | undefined;
          if (seen) {
            if (seen.request_hash !== requestHash) throw new AppError(409, 'Idempotency-Key was already used with a different request');
            return JSON.parse(seen.response_json) as ReturnType<typeof write>;
          }
        }
        const response = write(payload);
        if (key) recordEvent(db, token.id, key, requestHash, null, response.status === 201 ? 'created' : 'noop', response);
        return response;
      })
      .immediate();
    return c.json(result.body, result.status);
  };

  collections.get('/', (c) => {
    itemToken(c);
    const ids = db.prepare('SELECT id FROM collections ORDER BY name').all() as { id: string }[];
    return c.json({
      collections: ids.map(({ id }) => {
        const { slug, name, description, dedupeKeyFields, fields, statuses } = getCollection(db, id);
        return {
          slug,
          name,
          description,
          dedupeKeyFields,
          fields: fields.map(({ key, label, type, required, options }) => ({ key, label, type, required, options })),
          statuses: statuses.map(({ key, label }) => ({ key, label })),
        };
      }),
    });
  });

  /** Creates the item, or updates the one with the same dedupe key. Values set by hand are kept. */
  collections.post('/:id/items', (c) => {
    const token = itemToken(c);
    return once(c, token, (payload) => {
      const { session, ...input } = createBody.parse(payload);
      const collection = getCollection(db, c.req.param('id'));
      const actor = `token:${token.id}`;
      statusId(collection, input.status);
      const existing = findByDedupe(db, collection, input.title, validateData(db, collection, input.data, false));
      const outcome = existing
        ? updateFromFinding(db, collection, existing, input.data, actor, input.status ?? undefined)
        : { id: createItem(db, collection, input, actor), written: Object.keys(input.data), kept: [] };
      linkSession(token, outcome.id, session, existing ? 'update' : 'origin');
      audit(db, actor, existing ? 'item.update' : 'item.create', 'item', outcome.id);
      const { version } = getItem(db, collection, outcome.id);
      return {
        status: existing ? 200 : 201,
        body: { id: outcome.id, version, created: !existing, written: outcome.written, kept_manual: outcome.kept },
      };
    });
  });

  collections.patch('/:id/items/:itemId', (c) => {
    const token = itemToken(c);
    return once(c, token, (payload) => {
      const { session, data = {}, status } = updateBody.parse(payload);
      const collection = getCollection(db, c.req.param('id'));
      const itemId = c.req.param('itemId');
      const actor = `token:${token.id}`;
      statusId(collection, status);
      if (getItem(db, collection, itemId).mergedIntoId) throw new AppError(409, 'Item was merged into another item');
      const outcome = updateFromFinding(db, collection, itemId, data, actor, status ?? undefined);
      linkSession(token, itemId, session, 'update');
      audit(db, actor, 'item.update', 'item', itemId);
      const { version } = getItem(db, collection, itemId);
      return { status: 200, body: { id: itemId, version, created: false, written: outcome.written, kept_manual: outcome.kept } };
    });
  });

  return [
    { path: 'publish-fields', routes: settings },
    { path: 'v1/publish', routes: publish, public: true },
    { path: 'v1/collections', routes: collections, public: true },
  ];
}
