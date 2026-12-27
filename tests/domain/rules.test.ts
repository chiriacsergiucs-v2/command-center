import { describe, expect, test } from 'vitest';
import { regexTest } from '../../src/server/rules/context.js';
import { type Condition, type EvalContext, evaluate, ruleSchema, type Target } from '../../src/shared/rules.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;

const ctx: EvalContext = {
  prompts: ['Please Compare laptops', 'second prompt'],
  responses: ['I recommend the Lenovo X1'],
  conversation: 'Please Compare laptops\n\nI recommend the Lenovo X1',
  metadata: { title: 'Laptop research', message_count: 3, started_at: '2026-01-15T10:00:00.000Z', ended_at: null },
  project: 'shopping',
  repository: null,
  tags: ['hardware', 'ro'],
  fields: { 'wishlist.price': [{ amount: 4500, currency: 'RON' }] },
};
const NOW = Date.parse('2026-01-20T00:00:00Z');
const run = (c: Condition) => evaluate(c, ctx, { regexTest, now: NOW }).result;
const prompt: Target = { kind: 'prompt' };
const meta = (key: 'title' | 'message_count' | 'started_at' | 'ended_at'): Target => ({ kind: 'metadata', key });
const text = (operator: any, value: string, target: Target = prompt, caseSensitive?: boolean): Condition => ({
  type: 'text',
  target,
  operator,
  value,
  caseSensitive,
});
const num = (operator: any, value: number, target = meta('message_count')): Condition => ({ type: 'number', target, operator, value });

describe('condition operators (R-4.3)', () => {
  test.each<[string, Condition, boolean]>([
    ['contains is case-insensitive', text('contains', 'compare'), true],
    ['contains case-sensitive', text('contains', 'compare', prompt, true), false],
    ['not_contains', text('not_contains', 'phone'), true],
    ['not_contains fails when any value has it', text('not_contains', 'second'), false],
    ['equals', text('equals', 'SECOND PROMPT'), true],
    ['equals partial', text('equals', 'second'), false],
    ['not_equals', text('not_equals', 'other'), true],
    ['not_equals present', text('not_equals', 'second prompt'), false],
    ['starts_with', text('starts_with', 'please'), true],
    ['ends_with', text('ends_with', 'laptops'), true],
    ['ends_with no', text('ends_with', 'please'), false],
    ['regex', text('regex', 'comp\\w+ lap'), true],
    ['regex case-sensitive', text('regex', '^please', prompt, true), false],
    ['exists', { type: 'exists', target: { kind: 'project' }, operator: 'exists' }, true],
    ['not_exists on null repository', { type: 'exists', target: { kind: 'repository' }, operator: 'not_exists' }, true],
    ['not_exists on null metadata', { type: 'exists', target: meta('ended_at'), operator: 'not_exists' }, true],
    ['lt', num('lt', 4), true],
    ['lte', num('lte', 3), true],
    ['gt', num('gt', 3), false],
    ['gte', num('gte', 3), true],
    ['eq', num('eq', 3), true],
    ['number on extracted money field', num('gt', 4000, { kind: 'field', collection: 'wishlist', field: 'price' }), true],
    ['date before', { type: 'date', target: meta('started_at'), operator: 'before', value: '2026-02-01' }, true],
    ['date after', { type: 'date', target: meta('started_at'), operator: 'after', value: '2026-02-01' }, false],
    ['within 7 days', { type: 'date', target: meta('started_at'), operator: 'within_days', value: 7 }, true],
    ['not within 1 day', { type: 'date', target: meta('started_at'), operator: 'within_days', value: 1 }, false],
    ['response target', text('contains', 'lenovo', { kind: 'response' }), true],
    ['conversation target', text('contains', 'lenovo', { kind: 'conversation' }), true],
    ['tags target', text('equals', 'ro', { kind: 'tags' }), true],
  ])('%s', (_name, condition, expected) => {
    expect(run(condition)).toBe(expected);
  });

  const yes = text('contains', 'compare');
  const no = text('contains', 'phone');
  test('AND / OR / NOT nest', () => {
    expect(run({ type: 'and', children: [yes, { type: 'not', child: no }, { type: 'or', children: [no, yes] }] })).toBe(true);
    expect(run({ type: 'and', children: [yes, { type: 'or', children: [no, { type: 'not', child: yes }] }] })).toBe(false);
    expect(run({ type: 'not', child: { type: 'not', child: yes } })).toBe(true);
  });

  test('an unclassified semantic leaf is unknown, never negated into a match', () => {
    const semantic: Condition = { type: 'semantic', target: prompt, prompt: 'shopping?' };
    expect(run(semantic)).toBeNull();
    expect(run({ type: 'not', child: semantic })).toBeNull();
    expect(run({ type: 'and', children: [semantic, no] })).toBe(false);
    expect(run({ type: 'or', children: [semantic, yes] })).toBe(true);
    expect(run({ type: 'and', children: [semantic, yes] })).toBeNull();
  });

  test('validation: invalid regex and more than 8 levels are rejected', () => {
    const rule = (condition: Condition) => ruleSchema.safeParse({ name: 'r', condition, actions: [{ kind: 'notify', title: 'x' }] }).success;
    const deep = (n: number): Condition => (n === 1 ? yes : { type: 'not', child: deep(n - 1) });
    expect(rule(deep(8))).toBe(true);
    expect(rule(deep(9))).toBe(false);
    expect(rule(text('regex', '('))).toBe(false);
  });
});

let external = 0;
async function ingest(app: App, content: string[], session: object = {}) {
  const id = (session as { external_id?: string }).external_id ?? `s${++external}`;
  const result = await app.call('/api/import', 'POST', {
    schema: 'session-export/v1',
    source: { id: 'test' },
    session: { external_id: id, revision: 1, status: 'active', title: `Session ${id}`, started_at: '2026-01-15T10:00:00Z', ...session },
    messages: content.map((c, index) => ({ index, role: index % 2 ? 'assistant' : 'user', content: c })),
    mode: 'full',
  });
  expect(result.status).toBe(201);
  return result.body.session_id as string;
}
const always: Condition = { type: 'text', target: { kind: 'conversation' }, operator: 'contains', value: 'laptop' };
const makeRule = async (app: App, actions: object[], extra: object = {}) => {
  const res = await app.call('/api/rules', 'POST', { name: 'rule', condition: always, actions, ...extra });
  expect(res.status).toBe(201);
  return res.body as { id: string; version: number };
};
async function makeCollection(app: App) {
  const res = await app.call('/api/collections', 'POST', {
    slug: 'notes',
    name: 'Notes',
    dedupeKeyFields: ['topic'],
    fields: [
      { key: 'topic', label: 'Topic', type: 'text' },
      { key: 'ref', label: 'Ref', type: 'text' },
    ],
    statuses: [
      { key: 'new', label: 'New' },
      { key: 'done', label: 'Done' },
    ],
  });
  expect(res.status).toBe(201);
  return res.body;
}
const count = (app: App, table: string) => (app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const runs = async (app: App, id: string) => (await app.call(`/api/rules/${id}/runs`)).body.runs as any[];
const addNote = { kind: 'add_item', collection: 'notes', title: 'Laptops', values: { topic: 'laptops', ref: '{{session_ref}}' } };

describe('rule engine', () => {
  test('end to end: push with a token, worker runs a deterministic rule, item has a traceable source', async () => {
    const app = await testApp();
    await makeCollection(app);
    const rule = await makeRule(app, [addNote]);
    const token = (await app.call('/api/tokens', 'POST', { label: 't', source: { slug: 'cli' } })).body.token;
    const pushed = await app.app.request('/api/v1/ingest/sessions', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'session-export/v1',
        source: { id: 'cli' },
        mode: 'full',
        session: { external_id: 'e2e', revision: 1, status: 'active', started_at: '2026-01-15T10:00:00Z' },
        messages: [{ index: 0, role: 'user', content: 'Which laptop should I buy?' }],
      }),
    });
    expect(pushed.status).toBe(201);
    const { session_id } = (await pushed.json()) as { session_id: string };
    await app.drain();
    const { items } = (await app.call('/api/collections/notes/items')).body;
    expect(items).toHaveLength(1);
    expect(items[0].data).toEqual({ topic: 'laptops', ref: session_id });
    const detail = (await app.call(`/api/collections/notes/items/${items[0].id}`)).body;
    const [run] = await runs(app, rule.id);
    expect(run.status).toBe('succeeded');
    expect(detail.sources[0]).toMatchObject({ sessionId: session_id, role: 'origin', ruleRunId: run.id });
    expect(detail.revisions[0].actor).toBe(`rule_run:${run.id}`);
    expect(count(app, 'api_usage')).toBe(0);
  });

  test('R-10.4: processing the same revision again does not run the rule twice', async () => {
    const app = await testApp();
    await makeCollection(app);
    const rule = await makeRule(app, [addNote]);
    await ingest(app, ['laptop'], { external_id: 'same' });
    await app.drain();
    app.db.prepare("UPDATE jobs SET status = 'queued', run_after = '2000-01-01' WHERE type IN ('process_session','run_rule')").run();
    await app.drain();
    expect(await runs(app, rule.id)).toHaveLength(1);
    expect((await app.call('/api/collections/notes/items')).body.total).toBe(1);
  });

  test('reprocess is a new run that updates the item instead of duplicating it (R-5.11)', async () => {
    const app = await testApp();
    await makeCollection(app);
    const rule = await makeRule(app, [addNote, { kind: 'extract_decisions_requirements' }, { kind: 'unanswered_questions' }, { kind: 'summarize' }]);
    await ingest(app, ['laptop\nDecision: buy it\nMust have 16GB\nWhich one?']);
    await app.drain();
    const before = [count(app, 'items'), count(app, 'decisions'), count(app, 'knowledge_records')];
    expect(before).toEqual([1, 1, 3]);
    for (let i = 0; i < 2; i++) {
      const res = await app.call(`/api/rules/${rule.id}/reprocess`, 'POST', {});
      expect(res.body).toMatchObject({ queued: true, sessions: 1, estimatedModelRuns: 0 });
      await app.drain();
    }
    expect([count(app, 'items'), count(app, 'decisions'), count(app, 'knowledge_records')]).toEqual(before);
    expect((await runs(app, rule.id)).map((r) => r.runNo).sort()).toEqual([0, 1, 2]);
  });

  test('a dry-run reprocess queues nothing', async () => {
    const app = await testApp();
    await makeCollection(app);
    await ingest(app, ['laptop']);
    await app.drain();
    const rule = await makeRule(app, [addNote]);
    const jobs = count(app, 'jobs');
    expect((await app.call(`/api/rules/${rule.id}/reprocess`, 'POST', { dryRun: true })).body).toMatchObject({ queued: false, runs: 1 });
    expect(count(app, 'jobs')).toBe(jobs);
  });

  test('preview shows the trace and planned actions and writes nothing', async () => {
    const app = await testApp();
    await makeCollection(app);
    const sessionId = await ingest(app, ['laptop']);
    await app.drain();
    const tables = ['items', 'rules', 'rule_runs', 'jobs', 'knowledge_records', 'notifications', 'item_sources', 'audit_log'];
    const before = tables.map((t) => count(app, t));
    const res = await app.call('/api/rules/preview', 'POST', {
      sessionId,
      rule: { name: 'draft', condition: always, actions: [addNote, { kind: 'notify', title: 'n' }, { kind: 'summarize', mode: 'ai' }] },
    });
    expect(res.body).toMatchObject({ matched: true, inScope: true });
    expect(res.body.trace.result).toBe(true);
    expect(res.body.plannedActions.map((a: any) => [a.kind, a.usesAi, a.blocked !== null])).toEqual([
      ['add_item', false, false],
      ['notify', false, false],
      ['summarize', true, true],
    ]);
    expect(tables.map((t) => count(app, t))).toEqual(before);
  });

  test('E6: a catastrophic regex is stopped in time, with a clear error and a failed run', async () => {
    const app = await testApp();
    await makeCollection(app);
    const sessionId = await ingest(app, [`laptop ${'a'.repeat(5000)}!`]);
    const rule = await makeRule(app, [addNote], { condition: { type: 'text', target: { kind: 'prompt' }, operator: 'regex', value: '(a+)+$' } });
    const started = Date.now();
    const preview = await app.call(`/api/rules/${rule.id}/preview`, 'POST', { sessionId });
    expect(preview.status).toBe(422);
    expect(preview.body.error).toMatch(/regular expression/i);
    await app.drain();
    expect(Date.now() - started).toBeLessThan(5000);
    const [run] = await runs(app, rule.id);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/regular expression/i);
    expect(count(app, 'items')).toBe(0);
  });

  test('R-10.2 / E8: A triggers B triggers A stops and records a failure', async () => {
    const app = await testApp();
    await ingest(app, ['laptop']);
    await app.drain();
    const notify = { kind: 'notify', title: 'hi' };
    const a = await makeRule(app, [notify]);
    const b = await makeRule(app, [{ kind: 'trigger_rule', ruleId: a.id }]);
    expect((await app.call(`/api/rules/${a.id}`, 'PUT', { name: 'A', condition: always, actions: [{ kind: 'trigger_rule', ruleId: b.id }] })).status).toBe(200);
    await app.call(`/api/rules/${a.id}/reprocess`, 'POST', {});
    await app.drain();
    const all = [...(await runs(app, a.id)), ...(await runs(app, b.id))];
    expect(all).toHaveLength(3);
    expect(
      all
        .filter((r) => r.status === 'failed')
        .map((r) => r.error)
        .join(),
    ).toMatch(/recursion guard/);
    expect(count(app, 'jobs')).toBeLessThan(10);
  });

  test('R-10.2: a trigger chain stops after depth 3', async () => {
    const app = await testApp();
    await ingest(app, ['laptop']);
    await app.drain();
    let next = (await makeRule(app, [{ kind: 'notify', title: 'last' }])).id;
    const chain = [next];
    for (let i = 0; i < 4; i++) {
      next = (await makeRule(app, [{ kind: 'trigger_rule', ruleId: next }])).id;
      chain.unshift(next);
    }
    await app.call(`/api/rules/${chain[0]}/reprocess`, 'POST', {});
    await app.drain();
    const last = await runs(app, chain[4]!);
    expect(last.map((r) => r.status)).toEqual(['failed']);
    expect(last[0].error).toMatch(/recursion guard/);
    expect((await runs(app, chain[3]!))[0].depth).toBe(3);
    expect(count(app, 'notifications')).toBe(0);
  });

  test('R-4.4/R-4.5: update_item changes only the linked item; rules read extracted fields', async () => {
    const app = await testApp();
    await makeCollection(app);
    const first = await makeRule(app, [addNote]);
    const sessionId = await ingest(app, ['laptop']);
    await app.drain();
    await app.call('/api/collections/notes/items', 'POST', { title: 'Unrelated', data: { topic: 'other' } });
    await app.call(`/api/rules/${first.id}`, 'DELETE');
    const second = await makeRule(
      app,
      [
        { kind: 'update_item', collection: 'notes', status: 'done' },
        { kind: 'categorize', categories: ['laptop', 'phone'] },
      ],
      {
        condition: { type: 'text', target: { kind: 'field', collection: 'notes', field: 'topic' }, operator: 'equals', value: 'laptops' },
      },
    );
    await app.call(`/api/rules/${second.id}/reprocess`, 'POST', { filter: { sessionIds: [sessionId] } });
    await app.drain();
    const { items } = (await app.call('/api/collections/notes/items')).body;
    expect(Object.fromEntries(items.map((i: any) => [i.title, i.status]))).toEqual({ Laptops: 'done', Unrelated: 'new' });
    expect((await runs(app, second.id))[0].result.actions[1].categories).toEqual(['laptop']);
  });

  test('R-4.6: without a key, deterministic actions run and AI work waits, with no model call', async () => {
    const app = await testApp();
    await makeCollection(app);
    const mixed = await makeRule(app, [addNote, { kind: 'summarize', mode: 'ai' }]);
    const semantic = await makeRule(app, [{ kind: 'notify', title: 'x' }], {
      condition: { type: 'semantic', target: { kind: 'conversation' }, prompt: 'shopping?' },
    });
    const shortcut = await makeRule(app, [{ kind: 'notify', title: 'y' }], {
      condition: { type: 'or', children: [{ type: 'semantic', target: { kind: 'conversation' }, prompt: 'p' }, always] },
    });
    await ingest(app, ['laptop']);
    await app.drain();
    expect(count(app, 'items')).toBe(1);
    expect((await runs(app, mixed.id))[0].error).toMatch(/waiting for API key/);
    expect((await runs(app, semantic.id))[0].error).toMatch(/waiting for API key/);
    expect((await runs(app, shortcut.id))[0].status).toBe('succeeded');
    expect(app.db.prepare('SELECT title FROM notifications').all()).toEqual([{ title: 'y' }]);
    expect(count(app, 'api_usage')).toBe(0);
  });

  test('a disabled or out-of-scope rule does not run', async () => {
    const app = await testApp();
    const off = await makeRule(app, [{ kind: 'notify', title: 'x' }], { enabled: false });
    const executionOnly = await makeRule(app, [{ kind: 'notify', title: 'x' }], { scope: 'execution' });
    await ingest(app, ['laptop']);
    await app.drain();
    expect(await runs(app, off.id)).toEqual([]);
    expect(await runs(app, executionOnly.id)).toEqual([]);
  });

  test('a stale rule edit is refused and versions are kept', async () => {
    const app = await testApp();
    const rule = await makeRule(app, [{ kind: 'notify', title: 'x' }]);
    const body = { name: 'n2', condition: always, actions: [{ kind: 'notify', title: 'x' }], version: 1 };
    expect((await app.call(`/api/rules/${rule.id}`, 'PUT', body)).body.version).toBe(2);
    expect((await app.call(`/api/rules/${rule.id}`, 'PUT', body)).status).toBe(409);
    expect((await app.call(`/api/rules/${rule.id}/versions`)).body.versions.map((v: any) => v.version)).toEqual([2, 1]);
  });
});
