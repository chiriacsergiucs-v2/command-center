import { describe, expect, test } from 'vitest';
import { sha256 } from '../../src/server/db.js';
import { canonicalJson } from '../../src/shared/session-export.js';
import { testApp } from '../helpers.js';

type Msg = { index: number; role: string; content: string };
const msgs = (...contents: string[]): Msg[] => contents.map((content, index) => ({ index, role: index % 2 ? 'assistant' : 'user', content }));
function payload(over: { session?: object; messages?: Msg[]; mode?: string; base_revision?: number; source?: string; content_hash?: string } = {}) {
  return {
    schema: 'session-export/v1',
    source: { id: over.source ?? 'laptop' },
    session: { external_id: 'ext-1', revision: 1, status: 'active', title: 'Alpha', started_at: '2026-03-01T10:00:00Z', tags: ['one'], ...over.session },
    messages: over.messages ?? msgs('hello zebra', 'hi there'),
    mode: over.mode ?? 'full',
    ...(over.base_revision === undefined ? {} : { base_revision: over.base_revision }),
    ...(over.content_hash === undefined ? {} : { content_hash: over.content_hash }),
  };
}

async function setup() {
  const t = await testApp();
  const token = (await t.call('/api/tokens', 'POST', { label: 'ci', source: { slug: 'laptop' } })).body as { id: string; token: string };
  const push = async (body: unknown, headers: Record<string, string> = {}, bearer = token.token) => {
    const response = await t.app.request('/api/v1/ingest/sessions', {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const count = (table: string, where = '1') => (t.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n;
  const list = async (query = '') => (await t.call(`/api/sessions${query}`)).body;
  return { ...t, token, push, count, list };
}

describe('tokens', () => {
  test('the token is shown once and only its hash is stored', async () => {
    const { db, call, token, count } = await setup();
    const row = db.prepare('SELECT token_hash FROM api_tokens').get() as { token_hash: string };
    expect(row.token_hash).toBe(sha256(token.token));
    const listed = await call('/api/tokens');
    expect(listed.text).not.toContain(token.token);
    expect(listed.text).not.toContain(row.token_hash);
    expect(count('audit_log', "action = 'token.create'")).toBe(1);
  });

  test('ingestion needs a valid, unrevoked bearer token', async () => {
    const { app, call, push, token, count } = await setup();
    expect((await app.request('/api/v1/ingest/sessions', { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await push(payload(), {}, 'cc_wrong')).status).toBe(401);
    expect((await push(payload())).status).toBe(201);
    expect((await call(`/api/tokens/${token.id}`, 'DELETE')).status).toBe(200);
    expect((await push(payload({ session: { revision: 2 } }))).status).toBe(401);
    expect(count('session_revisions')).toBe(1);
    expect(count('audit_log', "action = 'token.revoke'")).toBe(1);
    expect((await call('/api/tokens/nope', 'DELETE')).status).toBe(404);
  });

  test("the token's source is authoritative", async () => {
    const { push, count } = await setup();
    expect((await push(payload({ source: 'other' }))).status).toBeGreaterThanOrEqual(400);
    expect(count('sessions')).toBe(0);
    expect(count('ingest_events', "outcome = 'rejected'")).toBe(1);
  });

  test('pushes are rate limited per token', async () => {
    const { push } = await setup();
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await push(payload())).status;
    expect(last).toBe(429);
  });
});

describe('validation and limits', () => {
  const bad: [string, unknown][] = [
    ['unknown schema', { ...payload(), schema: 'session-export/v2' }],
    ['bad status', payload({ session: { status: 'gone' } })],
    ['bad role', payload({ messages: [{ index: 0, role: 'robot', content: 'x' }] })],
    ['revision 0', payload({ session: { revision: 0 } })],
    ['bad date', payload({ session: { started_at: 'yesterday' } })],
    ['gap in full snapshot', payload({ messages: [{ index: 1, role: 'user', content: 'x' }] })],
    ['patch without base', payload({ mode: 'patch', session: { revision: 2 } })],
    ['2001 messages', payload({ messages: msgs(...Array.from({ length: 2001 }, () => 'x')) })],
    ['message over 200 KB', payload({ messages: msgs('x'.repeat(200 * 1024 + 1)) })],
    ['multibyte message over 200 KB', payload({ messages: msgs('é'.repeat(110 * 1024)) })],
  ];
  test.each(bad)('rejects %s', async (_name, body) => {
    const { push, count } = await setup();
    expect((await push(body)).status).toBe(422);
    expect(count('sessions')).toBe(0);
  });

  test('accepts exactly 2000 messages and a 200 KB message', async () => {
    const { push } = await setup();
    const messages = msgs('x'.repeat(200 * 1024), ...Array.from({ length: 1999 }, () => 'y'));
    expect((await push(payload({ messages }))).body.message_count).toBe(2000);
  });

  test('rejects a request body over 10 MB and malformed JSON', async () => {
    const { push, count } = await setup();
    const big = payload({ messages: msgs(...Array.from({ length: 60 }, () => 'x'.repeat(190 * 1024))) });
    expect((await push(big)).status).toBe(413);
    expect((await push('{nope')).status).toBe(400);
    expect(count('sessions')).toBe(0);
  });

  test('a client content_hash must match the body', async () => {
    const { push } = await setup();
    const base = payload();
    expect((await push({ ...base, content_hash: 'a'.repeat(64) })).status).toBe(422);
    const content_hash = sha256(canonicalJson({ session: base.session, messages: base.messages }));
    expect((await push({ ...base, content_hash })).status).toBe(201);
  });

  test('a failed write leaves nothing behind (E24)', async () => {
    const { db, push, count } = await setup();
    db.exec("CREATE TEMP TRIGGER boom BEFORE INSERT ON messages WHEN new.idx = 1 BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect((await push(payload())).status).toBeGreaterThanOrEqual(400);
    for (const table of ['sessions', 'session_revisions', 'messages', 'session_tags', 'jobs']) expect(count(table), table).toBe(0);
  });
});

describe('revisions', () => {
  test('create, no-op, and one processing job per revision', async () => {
    const { push, count } = await setup();
    const first = await push(payload());
    expect(first).toMatchObject({ status: 201, body: { revision: 1, outcome: 'created', message_count: 2 } });
    const again = await push(payload());
    expect(again).toMatchObject({ status: 200, body: { outcome: 'noop', session_id: first.body.session_id } });
    expect(count('session_revisions')).toBe(1);
    expect(count('jobs', "type = 'process_session'")).toBe(1);
  });

  test('an Idempotency-Key replays the stored result and cannot be reused for another body', async () => {
    const { push, count } = await setup();
    const headers = { 'idempotency-key': 'k1' };
    const first = await push(payload(), headers);
    const replay = await push(payload(), headers);
    expect(replay).toEqual(first);
    expect((await push(payload({ session: { revision: 2 } }), headers)).status).toBe(409);
    expect(count('session_revisions')).toBe(1);
    expect((await push(payload(), { 'idempotency-key': 'x'.repeat(201) })).status).toBe(400);
  });

  test('same revision with different content is a recorded conflict (E2)', async () => {
    const { push, count, db } = await setup();
    await push(payload());
    const clash = await push(payload({ messages: msgs('changed') }));
    expect(clash).toMatchObject({ status: 409, body: { current_revision: 1 } });
    expect(count('ingest_events', "outcome = 'conflict'")).toBe(1);
    expect(db.prepare('SELECT content FROM messages WHERE idx = 0').get()).toEqual({ content: 'hello zebra' });
  });

  test('a lower revision is refused', async () => {
    const { push } = await setup();
    await push(payload({ session: { revision: 3 } }));
    expect(await push(payload({ session: { revision: 2 } }))).toMatchObject({ status: 409, body: { current_revision: 3 } });
  });

  test('a patch before its base returns expected_revision (E3)', async () => {
    const { push, count } = await setup();
    const early = await push(payload({ mode: 'patch', base_revision: 1, session: { revision: 2 } }));
    expect(early).toMatchObject({ status: 409, body: { expected_revision: 0 } });
    expect(count('sessions')).toBe(0);
    await push(payload());
    const stale = await push(payload({ mode: 'patch', base_revision: 4, session: { revision: 5 }, messages: [] }));
    expect(stale).toMatchObject({ status: 409, body: { expected_revision: 1 } });
    const gap = await push(payload({ mode: 'patch', base_revision: 1, session: { revision: 2 }, messages: [{ index: 5, role: 'user', content: 'far' }] }));
    expect(gap).toMatchObject({ status: 409, body: { expected_revision: 1 } });
    expect(count('session_revisions')).toBe(1);
  });

  test('a patch appends and edits messages, keeps history and is replayable', async () => {
    const { push, call, count } = await setup();
    const id = (await push(payload())).body.session_id;
    const patch = payload({
      mode: 'patch',
      base_revision: 1,
      session: { revision: 2 },
      messages: [
        { index: 1, role: 'assistant', content: 'edited' },
        { index: 2, role: 'user', content: 'third' },
      ],
    });
    expect(await push(patch)).toMatchObject({ status: 201, body: { message_count: 3 } });
    expect((await push(patch)).status).toBe(200);
    const detail = (await call(`/api/sessions/${id}`)).body;
    expect(detail.messages.map((m: Msg) => m.content)).toEqual(['hello zebra', 'edited', 'third']);
    expect(detail.messages[1].earlier_versions).toBe(1);
    expect(detail.revisions.map((r: { revision: number }) => r.revision)).toEqual([2, 1]);
    expect(count('message_versions', "content = 'hi there'")).toBe(1);
  });

  test('a shorter full snapshot removes trailing messages from the session and the search index', async () => {
    const { push, list } = await setup();
    await push(payload({ messages: msgs('keep', 'dropme') }));
    await push(payload({ session: { revision: 2 }, messages: msgs('keep') }));
    expect((await list('?q=dropme')).total).toBe(0);
    expect((await list()).sessions[0].message_count).toBe(1);
  });

  test('archive then reactivate creates new revisions (E4)', async () => {
    const { push, list } = await setup();
    await push(payload());
    expect((await push(payload({ session: { revision: 2, status: 'archived' } }))).status).toBe(201);
    expect((await list('?status=archived')).total).toBe(1);
    expect((await push(payload({ session: { revision: 3, status: 'active' } }))).status).toBe(201);
    expect((await list('?status=archived')).total).toBe(0);
    expect((await list()).sessions[0]).toMatchObject({ status: 'active', revision: 3 });
  });

  test('long sessions arrive as several patches (E5)', async () => {
    const { push } = await setup();
    const block = (from: number) => Array.from({ length: 2000 }, (_, i) => ({ index: from + i, role: 'user', content: 'm' }));
    await push(payload({ messages: block(0) }));
    const second = await push(payload({ mode: 'patch', base_revision: 1, session: { revision: 2 }, messages: block(2000) }));
    expect(second.body.message_count).toBe(4000);
  });
});

describe('search, filters and bulk actions', () => {
  async function seeded() {
    const t = await setup();
    const a = (await t.push(payload({ session: { external_id: 'a', project: 'apollo', repo: 'org/a', tags: ['red'] } }))).body.session_id as string;
    const b = (
      await t.push(
        payload({
          session: {
            external_id: 'b',
            title: 'Beta crème',
            project: 'boreas',
            repo: 'org/b',
            tags: ['blue'],
            started_at: '2026-04-15T23:00:00Z',
            status: 'archived',
          },
          messages: msgs('giraffe'),
        }),
      )
    ).body.session_id as string;
    return { ...t, a, b };
  }

  test('full text covers titles, messages and metadata', async () => {
    const { list, a, b } = await seeded();
    const ids = async (q: string) => (await list(q)).sessions.map((s: { id: string }) => s.id);
    expect(await ids('?q=zebra')).toEqual([a]);
    expect(await ids('?q=gira')).toEqual([b]);
    expect(await ids('?q=creme')).toEqual([b]);
    expect(await ids('?q=apollo')).toEqual([a]);
    expect(await ids('?q=nothing')).toEqual([]);
  });

  test('hostile search text does not break the query', async () => {
    const { call } = await seeded();
    for (const q of ['"', 'a"b', '*', '-', 'NOT', 'x:y', '(', 'AND OR']) {
      expect((await call(`/api/sessions?q=${encodeURIComponent(q)}`)).status, q).toBe(200);
    }
  });

  test('filters by source, project, repo, tag, status and date range', async () => {
    const { list, call, a, b } = await seeded();
    const ids = async (q: string) => (await list(q)).sessions.map((s: { id: string }) => s.id);
    expect(await ids('?source=laptop')).toEqual([b, a]);
    expect(await ids('?source=none')).toEqual([]);
    expect(await ids('?project=apollo')).toEqual([a]);
    expect(await ids('?repo=org/b')).toEqual([b]);
    expect(await ids('?tag=red')).toEqual([a]);
    expect(await ids('?status=archived')).toEqual([b]);
    expect(await ids('?from=2026-04-01')).toEqual([b]);
    expect(await ids('?to=2026-04-15')).toEqual([b, a]);
    expect(await ids('?to=2026-04-14')).toEqual([a]);
    expect((await call('/api/sessions?status=bogus')).status).toBe(422);
    expect((await call('/api/sessions?page_size=1000')).status).toBe(422);
    expect((await call('/api/sessions/filters')).body).toMatchObject({ sources: ['laptop'], projects: ['apollo', 'boreas'], tags: ['blue', 'red'] });
  });

  test('bulk tag and bulk delete are audited', async () => {
    const { call, list, count, a, b } = await seeded();
    expect((await call('/api/sessions/bulk-tags', 'POST', { ids: [a, b, 'missing'], tags: ['shared'] })).body).toEqual({ updated: 2 });
    expect((await list('?tag=shared')).total).toBe(2);
    expect((await list('?q=shared')).total).toBe(2);
    expect((await call('/api/sessions/bulk-tags', 'POST', { ids: [], tags: ['x'] })).status).toBe(422);
    const many = Array.from({ length: 50 }, (_, i) => `t${i}`);
    expect((await call('/api/sessions/bulk-tags', 'POST', { ids: [a], tags: many })).status).toBe(422);
    expect((await call('/api/sessions/bulk-delete', 'POST', { ids: [a, b] })).body).toEqual({ deleted: 2 });
    expect((await list()).total).toBe(0);
    expect(count('audit_log', "action = 'session.delete'")).toBe(2);
  });
});

describe('deletion (R-12.9, E26, E27)', () => {
  test('removes content and search rows; referencing rows keep their claim with source_deleted', async () => {
    const { db, push, call, count } = await setup();
    const id = (await push(payload())).body.session_id as string;
    const message = (db.prepare('SELECT id FROM messages WHERE idx = 0').get() as { id: string }).id;
    const at = '2026-03-01T00:00:00Z';
    const collection = (db.prepare('SELECT id FROM collections LIMIT 1').get() as { id: string }).id;
    db.prepare("INSERT INTO items (id, collection_id, title, data_json, created_at, updated_at) VALUES ('i', ?, 't', '{}', ?, ?)").run(collection, at, at);
    db.prepare(
      "INSERT INTO item_sources (id, item_id, session_id, message_id, role, char_start, char_end, excerpt, created_at) VALUES ('s','i',?,?,'origin',0,5,'hello',?)",
    ).run(id, message, at);
    db.prepare("INSERT INTO claims (id, predicate, value_text, observed_at, created_at) VALUES ('c','p','v',?,?)").run(at, at);
    db.prepare("INSERT INTO claim_sources (id, claim_id, session_id, message_id, excerpt) VALUES ('cs','c',?,?,'hello')").run(id, message);
    db.prepare(
      "INSERT INTO knowledge_records (id, kind, body, session_id, message_id, excerpt, created_at, updated_at) VALUES ('k','summary','b',?,?,'hello',?,?)",
    ).run(id, message, at, at);

    expect((await call(`/api/sessions/${id}`, 'DELETE')).status).toBe(200);

    expect((await call(`/api/sessions/${id}`)).status).toBe(404);
    for (const table of ['sessions', 'messages', 'session_revisions', 'session_tags']) expect(count(table), table).toBe(0);
    expect(count('search_fts', "kind IN ('session','message')")).toBe(0);
    for (const table of ['item_sources', 'claim_sources']) {
      expect(db.prepare(`SELECT source_deleted, excerpt FROM ${table}`).get(), table).toEqual({ source_deleted: 1, excerpt: null });
    }
    const record = db.prepare('SELECT excerpt, data_json FROM knowledge_records').get() as { excerpt: null; data_json: string };
    expect(record.excerpt).toBeNull();
    expect(JSON.parse(record.data_json).source_deleted).toBe(true);
    expect(count('jobs', "status = 'queued' AND type = 'process_session'")).toBe(0);
    expect((await call('/api/data/export')).text).not.toContain('hello zebra');
    expect(count('audit_log', "action = 'session.delete'")).toBe(1);
  });
});

describe('manual import (R-3.10)', () => {
  test('uses the same schema and rules as the API', async () => {
    const { call, count } = await setup();
    const first = await call('/api/import', 'POST', payload({ source: 'manual-src' }));
    expect(first.status).toBe(201);
    expect((await call('/api/import', 'POST', payload({ source: 'manual-src' }))).status).toBe(200);
    expect((await call('/api/import', 'POST', payload({ source: 'manual-src', messages: msgs('other') }))).status).toBe(409);
    expect((await call('/api/import', 'POST', { junk: true })).status).toBe(422);
    expect(count('ingest_events', "outcome = 'manual_import'")).toBe(1);
    expect(count('audit_log', "action = 'session.import'")).toBe(1);
    expect(count('jobs', "type = 'process_session'")).toBe(1);
  });

  test('needs a signed-in user', async () => {
    const { app } = await setup();
    expect((await app.request('/api/import', { method: 'POST', body: JSON.stringify(payload()) })).status).toBe(401);
  });
});
