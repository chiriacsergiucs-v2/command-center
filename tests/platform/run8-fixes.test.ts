import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createCollection, createItem, getCollection, updateFromFinding } from '../../src/server/collections/service.js';
import { openDb, truncateWal } from '../../src/server/db.js';
import { enqueue, recoverStaleJobs } from '../../src/server/jobs.js';
import { indexDoc, removeDoc } from '../../src/server/search.js';
import { collectionSchema } from '../../src/shared/collections.js';
import { api, setCsrfToken } from '../../src/web/api.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;
const session = (externalId: string, content: string, startedAt = '2026-01-01T00:00:00Z') => ({
  schema: 'session-export/v1',
  source: { id: 'laptop' },
  mode: 'full',
  session: { external_id: externalId, revision: 1, status: 'active', started_at: startedAt },
  messages: [{ index: 0, role: 'user', content }],
});
const exists = { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' };
const rule = async (app: App, name: string, actions: unknown[]) => (await app.call('/api/rules', 'POST', { name, condition: exists, actions })).body;

afterEach(() => vi.unstubAllGlobals());

describe('deleted text', () => {
  test('leaves neither the database file nor its log', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-del-')), 'app.db');
    const db = openDb(file);
    indexDoc(db, 'message', 'kept', '', 'ordinary words');
    indexDoc(db, 'message', 'gone', '', 'zyxquokka');
    removeDoc(db, 'message', 'gone');
    truncateWal(db);
    expect(fs.readFileSync(file).includes('zyxquokka')).toBe(false);
    expect(fs.statSync(`${file}-wal`).size).toBe(0);
    expect(db.prepare('SELECT ref_id FROM search_fts').all()).toEqual([{ ref_id: 'kept' }]);
    expect(db.prepare('SELECT ref_id FROM search_rows').all()).toEqual([{ ref_id: 'kept' }]);
    db.close();
  });
});

describe('rules', () => {
  test('a deleted trigger target does not fail the rule that names it', async () => {
    const app = await testApp();
    const target = await rule(app, 'b', [{ kind: 'categorize', mode: 'deterministic', categories: ['alpha'] }]);
    await rule(app, 'a', [
      { kind: 'categorize', mode: 'deterministic', categories: ['beta'] },
      { kind: 'trigger_rule', ruleId: target.id },
    ]);
    expect((await app.call(`/api/rules/${target.id}`, 'DELETE')).status).toBe(200);
    await app.call('/api/import', 'POST', session('e', 'beta'));
    await app.drain();
    expect(app.db.prepare("SELECT body FROM knowledge_records WHERE kind = 'category'").all()).toEqual([{ body: 'beta' }]);
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM rule_runs WHERE status = 'failed'").get()).toEqual({ n: 0 });
  });

  test('a pattern that cannot run is refused when saved', async () => {
    const app = await testApp();
    const condition = { type: 'text', target: { kind: 'conversation' }, operator: 'regex', value: 'foo\\-bar' };
    const reply = await app.call('/api/rules', 'POST', { name: 'r', condition, actions: [{ kind: 'trigger_rule', ruleId: 'x' }] });
    expect(reply.status).toBe(422);
  });

  test('a dead rule job marks its run failed', async () => {
    const { db } = await testApp();
    db.pragma('foreign_keys = OFF');
    db.prepare(
      `INSERT INTO rule_runs (id, rule_id, rule_version, session_id, session_revision, status, run_no) VALUES ('run', 'r', 1, 's', 1, 'running', 0)`,
    ).run();
    const id = enqueue(db, 'run_rule', { ruleId: 'r', version: 1, sessionId: 's', revision: 1, runNo: 0 }, { maxAttempts: 1 })!;
    db.prepare("UPDATE jobs SET status = 'running', attempts = 1, lease_until = '2000-01-01T00:00:00Z' WHERE id = ?").run(id);
    expect(recoverStaleJobs(db)).toBe(1);
    expect(db.prepare("SELECT status FROM rule_runs WHERE id = 'run'").get()).toEqual({ status: 'failed' });
  });
});

describe('bad input', () => {
  test('is a 4xx or an empty result, never a 500', async () => {
    const app = await testApp();
    const [collection] = (await app.call('/api/collections')).body.collections;
    expect((await app.call(`/api/collections/${collection.id}/items?filters=%5B`)).status).toBe(422);
    expect((await app.call('/api/data/audit?offset=1.5')).status).toBe(200);
    expect((await app.call('/api/sessions?q=a%00b')).status).toBe(200);
  });

  test('a missing built asset is not answered with the page', async () => {
    const app = await testApp();
    const reply = await app.app.request('/assets/old-chunk.js');
    expect(reply.status).toBe(404);
    expect(reply.headers.get('cache-control')).toBeNull();
  });
});

describe('web requests', () => {
  test('a replaced CSRF token is fetched once and the request repeated', async () => {
    const sent: (string | undefined)[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
      if (url === '/api/auth/state') return Response.json({ csrfToken: 'new' });
      sent.push(init?.headers?.['x-csrf-token']);
      return init?.headers?.['x-csrf-token'] === 'new' ? Response.json({ ok: true }) : Response.json({ error: 'Invalid CSRF token' }, { status: 403 });
    });
    setCsrfToken('old');
    await expect(api('/thing', 'POST', {})).resolves.toEqual({ ok: true });
    expect(sent).toEqual(['old', 'new']);
    setCsrfToken(null);
  });
});

describe('stored data', () => {
  test('a finding still merges into entries that hold a removed sub-field', async () => {
    const app = await testApp();
    const list = (keys: string[]) => ({
      key: 'offers',
      label: 'Offers',
      type: 'list',
      options: { fields: keys.map((k) => ({ key: k, label: k, type: 'text' })) },
    });
    const id = createCollection(app.db, collectionSchema.parse({ slug: 'deals', name: 'Deals', fields: [list(['shop', 'date'])] }));
    const item = createItem(app.db, getCollection(app.db, id), { title: 't', data: { offers: [{ shop: 'A', date: 'today' }] } }, 'owner');
    app.db.prepare('UPDATE collection_fields SET options_json = ? WHERE collection_id = ?').run(JSON.stringify(list(['shop']).options), id);
    updateFromFinding(app.db, getCollection(app.db, id), item, { offers: [{ shop: 'B' }] }, 'rule');
    const { data_json } = app.db.prepare('SELECT data_json FROM items WHERE id = ?').get(item) as { data_json: string };
    expect(JSON.parse(data_json).offers).toEqual([{ shop: 'A', date: 'today' }, { shop: 'B' }]);
  });

  test('a group used twice exports with distinct component ids and imports again', async () => {
    const app = await testApp();
    const group = (await app.call('/api/component-groups', 'POST', { title: 'g', components: [{ id: 'g1', kind: 'text', text: 'x' }] })).body.group.id;
    const made = await app.call('/api/prompts', 'POST', {
      title: 'p',
      components: [
        { id: 'a', kind: 'group', refId: group },
        { id: 'b', kind: 'group', refId: group },
      ],
    });
    expect(made.status).toBe(201);
    const file = (await app.call(`/api/prompts/export?ids=${made.body.prompt.id}`)).body;
    expect((await app.call('/api/prompts/import', 'POST', file)).status).toBeLessThan(300);
  });

  test('a date-only upper bound of a reprocess includes that day', async () => {
    const app = await testApp();
    const created = await rule(app, 'r', [{ kind: 'categorize', mode: 'deterministic', categories: ['alpha'] }]);
    await app.call('/api/import', 'POST', session('e', 'alpha', '2026-01-05T12:00:00Z'));
    const reply = await app.call(`/api/rules/${created.id}/reprocess`, 'POST', { filter: { to: '2026-01-05' }, dryRun: true });
    expect(reply.body).toMatchObject({ sessions: 1 });
  });
});
