import { describe, expect, test } from 'vitest';
import { widgetKinds } from '../../src/server/dashboard/widgets.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;

async function session(app: App, external: string, title: string, content: string, started = '2026-01-15T10:00:00Z') {
  const res = await app.call('/api/import', 'POST', {
    schema: 'session-export/v1',
    source: { id: 'test' },
    mode: 'full',
    session: { external_id: external, revision: 1, status: 'active', title, started_at: started, tags: ['kitchen'] },
    messages: [{ index: 0, role: 'user', content }],
  });
  return res.body.session_id as string;
}
const widgets = async (app: App) => (await app.call('/api/dashboard')).body.widgets as any[];

describe('dashboard (R-6)', () => {
  test('the default layout has all ten widgets and every entry links to a record', async () => {
    const app = await testApp();
    const sessionId = await session(app, 'a', 'Kettle', 'kettle?');
    const item = (await app.call('/api/collections/wishlist/items', 'POST', { title: 'K', data: { product_name: 'K' } })).body;
    app.db.prepare('UPDATE items SET reviewed = 0').run();
    const promptId = (await app.call('/api/prompts', 'POST', { title: 'P', body: 'b', favourite: true })).body.prompt.id;
    await app.drain();
    app.db.prepare("UPDATE jobs SET status = 'dead', last_error = 'boom' WHERE type = 'process_session'").run();
    const list = await widgets(app);
    expect(list.map((w) => w.kind).sort()).toEqual([...widgetKinds].sort());
    const by = Object.fromEntries(list.map((w) => [w.kind, w.data]));
    expect(by.recent_sessions.entries[0].href).toBe(`/sessions/${sessionId}`);
    expect(by.new_items.entries[0].href).toBe(`/collections/wishlist?item=${item.id}`);
    expect(by.pending_reviews.entries).toHaveLength(1);
    expect(by.collection_summary.entries[0]).toMatchObject({ href: '/collections/wishlist', detail: '1 items · 1 unreviewed' });
    expect(by.saved_prompts.entries[0].href).toBe(`/prompts/${promptId}`);
    expect(by.failures.entries[0]).toMatchObject({ href: `/sessions/${sessionId}` });
    expect(by.failures.entries[0].retryJobId).toBeTruthy();
    expect(by.recent_activity.entries.length).toBeGreaterThan(0);
    for (const w of list) for (const e of w.data.entries) expect(e.href).toMatch(/^\//);
    expect((await app.call(`/api/jobs/${by.failures.entries[0].retryJobId}/retry`, 'POST')).status).toBe(200);
  });

  test('order, size and configuration are saved; empty stays empty; delete restores defaults', async () => {
    const app = await testApp();
    const layout = [
      { kind: 'api_usage', w: 4, h: 1, config: {} },
      { kind: 'saved_prompts', w: 12, h: 3, config: { rows: 2, favouritesOnly: true } },
    ];
    expect((await app.call('/api/dashboard/layout', 'PUT', { widgets: layout })).status).toBe(200);
    expect((await widgets(app)).map(({ kind, w, h, config }) => ({ kind, w, h, config }))).toEqual(layout);
    const [first, second] = await widgets(app);
    await app.call('/api/dashboard/layout', 'PUT', { widgets: [second, first].map(({ data, ...w }) => w) });
    expect((await widgets(app)).map((w) => w.id)).toEqual([second.id, first.id]);
    expect((await app.call('/api/dashboard/layout', 'PUT', { widgets: [{ kind: 'nope', w: 1, h: 1 }] })).status).toBe(422);
    expect((await app.call('/api/dashboard/layout', 'PUT', { widgets: [{ kind: 'insights', w: 13, h: 1 }] })).status).toBe(422);
    await app.call('/api/dashboard/layout', 'PUT', { widgets: [] });
    expect(await widgets(app)).toEqual([]);
    await app.call('/api/dashboard/layout', 'DELETE');
    expect(await widgets(app)).toHaveLength(11);
  });
});

async function claim(app: App, entityId: string, sessionId: string, value: string) {
  const id = `claim-${value}`;
  app.db
    .prepare("INSERT INTO claims (id, subject_entity_id, predicate, value_text, observed_at, created_at) VALUES (?,?,'price',?,'2026-01-15','2026-01-15')")
    .run(id, entityId, value);
  app.db.prepare('INSERT INTO claim_sources (id, claim_id, session_id, excerpt) VALUES (?,?,?,?)').run(`src-${value}`, id, sessionId, `costs ${value}`);
  return id;
}

async function world() {
  const app = await testApp();
  expect(
    (
      await app.call('/api/rules', 'POST', {
        name: 'r',
        condition: { type: 'exists', target: { kind: 'prompt' }, operator: 'exists' },
        actions: [
          { kind: 'extract_entities', entityKinds: ['product'], pattern: 'Kettle\\w+' },
          { kind: 'unanswered_questions' },
          { kind: 'extract_decisions_requirements' },
        ],
      })
    ).status,
  ).toBe(201);
  const one = await session(app, 'one', 'Kettle price research', 'KettleX review\nDecision: buy KettleX\nIs it quiet?');
  const two = await session(app, 'two', 'Kettle price comparison', 'KettleX again and KettleXs', '2026-02-20T10:00:00Z');
  await app.drain();
  return { app, one, two };
}

describe('insights (R-11)', () => {
  test('entities have traceable claims, trends, repeated topics, and can be merged', async () => {
    const { app, one } = await world();
    const { entities, suggestions } = (await app.call('/api/insights/entities')).body;
    const x = entities.find((e: any) => e.name === 'KettleX');
    const xs = entities.find((e: any) => e.name === 'KettleXs');
    expect(x.sessions).toBe(2);
    const { claims } = (await app.call(`/api/insights/entities/${x.id}`)).body;
    const source = claims.flatMap((c: any) => c.sources).find((s: any) => s.sessionId === one);
    expect(source).toMatchObject({ href: `/sessions/${one}`, excerpt: 'KettleX', deleted: false });
    expect(app.db.prepare('SELECT COUNT(*) AS n FROM claims WHERE rule_run_id IS NULL').get()).toEqual({ n: 0 });
    expect(app.db.prepare('SELECT COUNT(*) AS n FROM claim_sources WHERE message_id IS NULL OR char_start IS NULL').get()).toEqual({ n: 0 });
    const trend = (await app.call('/api/insights/trends?bucket=month')).body;
    expect(trend.periods).toEqual(['2026-01', '2026-02']);
    expect(trend.series.find((s: any) => s.id === x.id).counts).toEqual([1, 1]);
    expect((await app.call('/api/insights/trends?bucket=week&of=topics')).body.series[0].label).toBe('kitchen');
    const repeated = (await app.call('/api/insights/repeated')).body;
    expect(repeated.topics.map((t: any) => t.label)).toEqual(expect.arrayContaining(['KettleX', 'kitchen']));
    expect(repeated.related[0].sessions).toHaveLength(2);
    expect(suggestions.map((s: any) => s.loser.name)).toContain('KettleXs');
    expect((await app.call(`/api/insights/entities/${x.id}/merge`, 'POST', { loserId: xs.id })).status).toBe(200);
    const after = (await app.call('/api/insights/entities')).body.entities;
    expect(after).toHaveLength(1);
    expect(after[0].aliases).toContain('KettleXs');
  });

  test('contradictions link different values from different sessions only', async () => {
    const { app, one, two } = await world();
    const entityId = (await app.call('/api/insights/entities')).body.entities[0].id;
    await claim(app, entityId, one, '100');
    await claim(app, entityId, one, '101');
    expect((await app.call('/api/insights/contradictions')).body.contradictions).toEqual([]);
    await claim(app, entityId, two, '200');
    const found = (await app.call('/api/insights/contradictions')).body.contradictions;
    expect(found).toHaveLength(2);
    expect(found[0].b.sources[0].href).toMatch(/^\/sessions\//);
  });

  test('unresolved questions and decisions have sources and status; gaps report thin collections', async () => {
    const { app, one } = await world();
    const { records } = (await app.call('/api/insights/unresolved')).body;
    expect(records.map((r: any) => r.body)).toEqual(['Is it quiet?']);
    expect(records[0].source.sessionId).toBe(one);
    expect((await app.call(`/api/insights/records/${records[0].id}`, 'PATCH', { status: 'resolved' })).status).toBe(200);
    expect((await app.call('/api/insights/unresolved')).body.records).toEqual([]);
    const [decision] = (await app.call('/api/insights/decisions')).body.decisions;
    expect(decision).toMatchObject({ summary: 'buy KettleX', status: 'decided' });
    expect(decision.source.excerpt).toContain('buy KettleX');
    await app.call(`/api/insights/decisions/${decision.id}`, 'PATCH', { status: 'reversed' });
    expect((await app.call('/api/insights/decisions')).body.decisions[0].status).toBe('reversed');
    const { gaps } = (await app.call('/api/insights/gaps')).body;
    expect(gaps.find((g: any) => g.scope === 'collection')).toMatchObject({ href: '/collections/wishlist' });
  });

  test('R-11.9 without a key returns sources and no answer', async () => {
    const { app } = await world();
    for (const res of [await app.call('/api/insights/query?q=KettleX'), await app.call('/api/insights/query', 'POST', { question: 'What about KettleX?' })]) {
      expect(res.body).toMatchObject({ apiKeyRequired: true, answer: null, verified: false, citations: [] });
      expect(res.body.claims.length).toBeGreaterThan(0);
      expect(res.body.sources.length).toBeGreaterThan(0);
    }
    expect((await app.call('/api/insights/query?q=a')).status).toBe(422);
  });

  test('insights need a signed-in user', async () => {
    const { app } = await testApp();
    expect((await app.request('/api/insights/entities')).status).toBe(401);
    expect((await app.request('/api/dashboard')).status).toBe(401);
  });
});
