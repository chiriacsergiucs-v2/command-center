/** Running-cost measures: background model, prompt caching, result cache, batches and price tiers. */
import { expect, test } from 'vitest';
import { pollBatches } from '../../src/server/anthropic/batch.js';
import { costMicros, priceFor } from '../../src/server/anthropic/store.js';
import { deleteSession } from '../../src/server/ingestion/store.js';
import { json, type MessageBody, wants } from './fake-anthropic.js';
import { app, disableSeededRules, startFake } from './setup.js';

const fake = await startFake();

type App = Awaited<ReturnType<typeof app>>;

const answer = (body: MessageBody) => (wants(body).includes('summary') ? json({ summary: 'ZEBRA-SUMMARY' }) : { text: 'OK' });

async function setup(actions: unknown[] = [{ kind: 'summarize', mode: 'ai' }]) {
  const t = await app();
  await disableSeededRules(t.call);
  fake.state.responder = answer;
  const rule = await t.call('/api/rules', 'POST', { name: 'sum', condition: { type: 'exists', target: { kind: 'prompt' }, operator: 'exists' }, actions });
  expect(rule.status).toBe(201);
  return { t, ruleId: rule.body.id as string };
}
const talk = [{ role: 'user', content: 'zebrafish TOPSECRET-PHRASE' }];
const runs = (t: App) => t.rows<{ status: string; error: string | null }>('SELECT status, error FROM rule_runs ORDER BY id');
const usage = (t: App) =>
  t.rows<{ model: string; cost: number; cached: number; batch: number }>('SELECT model, cost_usd_micros AS cost, cached, batch FROM api_usage ORDER BY id');
const dueNow = (t: App) => t.db.prepare("UPDATE jobs SET run_after = '2000-01-01T00:00:00.000Z' WHERE status = 'queued'").run();
const batching = (t: App) => t.call('/api/anthropic/settings', 'PUT', { batchBackground: true });
/** Ends the batches, collects them and runs the deferred jobs. */
async function land(t: App, outcome?: Parameters<typeof fake.finishBatches>[0]) {
  fake.finishBatches(outcome);
  await pollBatches(t.db);
  dueNow(t);
  await t.drain();
}

test('background calls use their own model, Sonnet by default; executions keep theirs', async () => {
  const { t } = await setup();
  expect((await t.call('/api/anthropic')).body).toMatchObject({ backgroundModel: 'claude-sonnet-5-6', defaultModel: 'claude-opus-5-6' });
  await t.ingest('s1', talk);
  await t.drain();
  expect(fake.calls().map((c) => c.body.model)).toEqual(['claude-sonnet-5-6']);
  await t.stream('/api/executions', { text: 'hi' });
  expect(fake.calls().at(-1)!.body.model).toBe('claude-opus-5-6');
  expect((await t.call('/api/anthropic/settings', 'PUT', { backgroundModel: 'nope' })).status).toBe(422);
  expect((await t.call('/api/anthropic/settings', 'PUT', { backgroundModel: 'claude-haiku-5-5' })).body.backgroundModel).toBe('claude-haiku-5-5');
});

test('only follow-up turns write the prompt cache, and the reservation counts the write', async () => {
  const t = await app();
  const first = await t.stream('/api/executions', { text: 'x'.repeat(40_000), pipelineId: null });
  expect(fake.calls()[0]!.body.cache_control).toBeUndefined();
  // About 10,000 tokens: $0.04 as plain input, $0.05 as a cache write. The limit lies between.
  await t.call('/api/anthropic/settings', 'PUT', { monthlyLimitUsd: (await t.call('/api/anthropic')).body.spentThisMonthUsd + 0.048 });
  const refused = await t.call(`/api/executions/${first.execution.id}/messages`, 'POST', { content: 'and?' });
  expect(refused.status).toBe(429);
  await t.call('/api/anthropic/settings', 'PUT', { monthlyLimitUsd: null });
  fake.state.responder = () => ({ text: 'more', usage: { input_tokens: 5, output_tokens: 10, cache_creation_input_tokens: 10_000 } });
  const next = await t.stream(`/api/executions/${first.execution.id}/messages`, { content: 'and?' });
  expect(fake.calls().at(-1)!.body.cache_control).toEqual({ type: 'ephemeral' });
  expect(next.execution.cacheWriteTokens).toBe(10_000);
  expect(usage(t).at(-1)!.cost).toBe(5 * 4 + 10 * 20 + 10_000 * 5);
});

test('an identical background request is answered from the cache for free; a reprocess or retry is not', async () => {
  const { t, ruleId } = await setup();
  await t.ingest('s1', talk);
  await t.drain();
  await t.ingest('s2', talk);
  await t.drain();
  expect(fake.calls()).toHaveLength(1);
  expect(usage(t).at(-1)).toMatchObject({ cost: 0, cached: 1 });
  expect(runs(t).map((r) => r.status)).toEqual(['succeeded', 'succeeded']);

  await t.call(`/api/rules/${ruleId}/reprocess`, 'POST', {});
  await new Promise((r) => setTimeout(r, 5));
  await t.drain();
  // Two sessions with the same content: the first run asks again, the second may reuse that new answer.
  expect(fake.calls()).toHaveLength(2);
});

test('answers that were cut off, refused or invalid are not cached', async () => {
  const { t } = await setup();
  const bad = [{ ...json({ summary: 'x' }), stopReason: 'max_tokens' }, { text: '', stopReason: 'refusal' }, json({ summary: '' }), json({ summary: '' })];
  fake.queue.push(...bad);
  for (const id of ['a', 'b', 'c']) {
    await t.ingest(id, talk);
    await t.drain();
  }
  expect(fake.calls()).toHaveLength(4);
  expect(t.rows('SELECT * FROM ai_cache')).toEqual([]);
});

test.each(['session', 'all'])('deleting (%s) leaves no cached text behind, and the export shows the cache until then', async (what) => {
  const { t } = await setup();
  fake.state.responder = () => json({ summary: 'repeats TOPSECRET-PHRASE' });
  const id = await t.ingest('s1', talk);
  await t.drain();
  expect(JSON.stringify((await t.call('/api/data/export')).body.tables.ai_cache)).toContain('TOPSECRET');
  if (what === 'session') await t.call(`/api/sessions/${id}`, 'DELETE');
  else await t.call('/api/data/delete-all', 'POST', { confirm: 'DELETE', password: 'correct-horse-battery' });
  for (const table of ['ai_cache', 'ai_batch_requests', 'ai_rejected']) expect(t.rows(`SELECT * FROM ${table}`), table).toEqual([]);
});

test('an answer that arrives after its session was deleted is not cached', async () => {
  const { t } = await setup();
  let deleted = false;
  fake.state.responder = (body) => {
    // Deleted while the model is answering.
    const { id } = t.db.prepare("SELECT id FROM sessions WHERE external_id = 's1'").get() as { id: string };
    deleteSession(t.db, id);
    deleted = true;
    return answer(body);
  };
  await t.ingest('s1', talk);
  await t.drain();
  expect(deleted).toBe(true);
  expect(t.rows('SELECT * FROM ai_cache')).toEqual([]);
});

test('retrying a failed job asks the model again', async () => {
  const { t } = await setup();
  await t.ingest('s1', talk);
  await t.drain();
  t.db.prepare("UPDATE jobs SET status = 'failed' WHERE type = 'run_rule'").run();
  t.db.prepare("UPDATE rule_runs SET status = 'failed'").run();
  await new Promise((r) => setTimeout(r, 5));
  const job = t.rows<{ id: string }>("SELECT id FROM jobs WHERE type = 'run_rule'")[0]!.id;
  expect((await t.call(`/api/jobs/${job}/retry`, 'POST')).status).toBe(200);
  await t.drain();
  expect(fake.calls()).toHaveLength(2);
});

test('batching: submitted once, no attempts used while waiting, billed at half price', async () => {
  const { t } = await setup([
    { kind: 'summarize', mode: 'ai' },
    { kind: 'unanswered_questions', mode: 'ai' },
  ]);
  fake.state.responder = (body) => json(wants(body).includes('summary') ? { summary: 'S' } : { questions: [] });
  await batching(t);
  await t.ingest('s1', talk);
  await t.drain();
  // Both actions submitted side by side.
  expect(fake.batches).toHaveLength(2);
  expect(fake.calls()).toHaveLength(0);
  expect((await t.call('/api/anthropic')).body.pendingBatchUsd).toBeGreaterThan(0);
  // A job run again, as after a restart, does not submit twice.
  dueNow(t);
  await t.drain();
  await pollBatches(t.db);
  expect(fake.batches).toHaveLength(2);
  expect(t.rows("SELECT attempts, status FROM jobs WHERE type = 'run_rule'")).toEqual([{ attempts: 0, status: 'queued' }]);
  expect(runs(t)).toEqual([{ status: 'queued', error: 'waiting for batch results' }]);

  await land(t);
  expect(runs(t)).toEqual([{ status: 'succeeded', error: null }]);
  expect(usage(t)).toEqual(Array(2).fill({ model: 'claude-sonnet-5-6', cost: (100 * 2 + 20 * 10) / 2, cached: 0, batch: 1 }));
  expect(t.rows('SELECT * FROM ai_batch_requests')).toEqual([]);
  expect(fake.batches.every((b) => b.deleted)).toBe(true);
});

test.each([{ type: 'errored' } as const, { type: 'expired' } as const, { type: 'canceled' } as const])(
  'a batch result of type $type is retried with a new batch and costs nothing',
  async (outcome) => {
    const { t } = await setup();
    await batching(t);
    await t.ingest('s1', talk);
    await t.drain();
    await land(t, () => outcome);
    dueNow(t);
    await t.drain();
    expect(fake.batches).toHaveLength(2);
    expect(usage(t)).toEqual([]);
    await land(t);
    expect(runs(t)[0]!.status).toBe('succeeded');
  },
);

test('an invalid batch request fails for good; an invalid answer gets one corrected batch', async () => {
  const { t } = await setup();
  await batching(t);
  await t.ingest('s1', talk);
  await t.drain();
  await land(t, () => ({ type: 'errored', errorType: 'invalid_request_error' }));
  expect(runs(t)[0]!.status).toBe('failed');
  expect(fake.batches).toHaveLength(1);

  await t.ingest('s2', [{ role: 'user', content: 'other' }]);
  await t.drain();
  await land(t, () => json({ summary: '' }));
  expect(fake.batches).toHaveLength(3);
  await land(t, () => json({ summary: 'fixed' }));
  expect(runs(t)[1]!.status).toBe('succeeded');
  expect(fake.batches).toHaveLength(3);
});

test('a removed key keeps the pending batch; saving it again collects it without resubmitting', async () => {
  const { t } = await setup();
  await batching(t);
  await t.ingest('s1', talk);
  await t.drain();
  await t.call('/api/anthropic/key', 'DELETE');
  fake.finishBatches();
  await pollBatches(t.db);
  dueNow(t);
  await t.drain();
  expect(runs(t)[0]).toEqual({ status: 'skipped', error: 'waiting for API key' });
  expect(t.rows('SELECT * FROM ai_batch_requests')).toHaveLength(1);
  await t.call('/api/anthropic/key', 'PUT', { key: 'sk-ant-test-again-0123' });
  await pollBatches(t.db);
  await t.drain();
  expect(runs(t).at(-1)!.status).toBe('succeeded');
  expect(fake.batches).toHaveLength(1);
});

/** Ages unconfirmed submissions past the settling time. */
const settle = (t: App) => t.db.prepare('UPDATE ai_batch_requests SET created_at = ?').run(new Date(Date.now() - 20 * 60_000).toISOString());

test('pending batches count against the spend limit', async () => {
  const { t } = await setup();
  await batching(t);
  // One batch reserves about $0.08: 16,000 output tokens of Sonnet at half price.
  await t.call('/api/anthropic/settings', 'PUT', { monthlyLimitUsd: 0.081 });
  await t.ingest('s1', talk);
  await t.ingest('s2', [{ role: 'user', content: 'other' }]);
  await t.drain();
  expect(fake.batches).toHaveLength(1);
  expect(runs(t).map((r) => r.error)).toContain('waiting for pending batches to free the budget');
});

test.each(['reset', 500])('a submission accepted but answered with %s stays reserved, is not sent again and is found later', async (failure) => {
  const { t } = await setup();
  await batching(t);
  fake.state.loseBatchResponse = failure;
  await t.ingest('s1', talk);
  for (let i = 0; i < 3; i++) {
    await t.drain();
    dueNow(t);
  }
  expect(fake.batches).toHaveLength(1);
  expect((await t.call('/api/anthropic')).body.pendingBatchUsd).toBeGreaterThan(0.07);
  settle(t);
  // Still running: the list shows a batch that may be this one, so nothing is given up.
  await pollBatches(t.db);
  expect(t.rows('SELECT batch_id FROM ai_batch_requests')).toEqual([{ batch_id: null }]);
  await land(t);
  expect(runs(t)[0]!.status).toBe('succeeded');
  expect(fake.batches).toHaveLength(1);
  expect(usage(t)).toMatchObject([{ cost: (100 * 2 + 20 * 10) / 2, batch: 1 }]);
});

test('a submission that never arrived is sent again once the batch list shows that', async () => {
  const { t } = await setup();
  await batching(t);
  fake.queue.push({ status: 500 });
  await t.ingest('s1', talk);
  await t.drain();
  expect(fake.batches).toHaveLength(0);
  settle(t);
  await pollBatches(t.db);
  dueNow(t);
  await t.drain();
  expect(fake.batches).toHaveLength(1);
});

test.each(['max_tokens', 'refusal', 'invalid'])('a %s batch answer is never cached or given to another request', async (kind) => {
  const { t } = await setup();
  await batching(t);
  await t.ingest('s1', talk);
  await t.drain();
  const bad = () => (kind === 'invalid' ? json({ summary: '' }) : { text: '', stopReason: kind });
  for (let i = 0; i < 2; i++) await land(t, bad);
  expect(runs(t)[0]!.status).toBe('failed');
  expect(t.rows('SELECT * FROM ai_cache')).toEqual([]);
  expect(t.rows('SELECT * FROM ai_rejected')).toEqual([]);
  await t.call('/api/anthropic/settings', 'PUT', { batchBackground: false });
  await t.ingest('s2', talk);
  await t.drain();
  expect(fake.calls()).toHaveLength(1);
  expect(runs(t)[1]!.status).toBe('succeeded');
});

test('deleting an unrelated session keeps cached answers and pending batches', async () => {
  const { t } = await setup();
  const other = await t.ingest('other', [{ role: 'system', content: 'x' }]);
  await t.drain();
  await batching(t);
  await t.ingest('s1', talk);
  await t.drain();
  await t.call(`/api/sessions/${other}`, 'DELETE');
  await land(t);
  expect(fake.batches).toHaveLength(1);
  const another = await t.ingest('another', [{ role: 'system', content: 'y' }]);
  await t.call(`/api/sessions/${another}`, 'DELETE');
  expect(t.rows('SELECT * FROM ai_cache').length).toBeGreaterThan(0);
});

test('an answer shared by two sessions goes when either is deleted', async () => {
  const { t } = await setup();
  await t.ingest('s1', talk);
  await t.drain();
  const second = await t.ingest('s2', talk);
  await t.drain();
  await t.call(`/api/sessions/${second}`, 'DELETE');
  expect(t.rows('SELECT * FROM ai_cache')).toEqual([]);
});

test('a new revision that removes messages removes what was cached from them', async () => {
  const { t } = await setup();
  fake.state.responder = (b) => json({ summary: JSON.stringify(b.messages).includes('TOPSECRET') ? 'has TOPSECRET' : 'clean' });
  await t.ingest('s1', [{ role: 'user', content: 'hi' }, ...talk]);
  await t.drain();
  await t.ingest('s1', [{ role: 'user', content: 'hi' }], 2);
  await t.drain();
  expect(JSON.stringify(t.rows('SELECT * FROM ai_cache'))).not.toContain('TOPSECRET');
});

test('deleting a session cancels pending batches and keeps none of their text', async () => {
  const { t } = await setup();
  await batching(t);
  const id = await t.ingest('s1', talk);
  await t.drain();
  await t.call(`/api/sessions/${id}`, 'DELETE');
  await pollBatches(t.db);
  expect(fake.batches[0]!.status).toBe('canceling');
  fake.finishBatches(() => json({ summary: 'repeats TOPSECRET-PHRASE' }));
  await pollBatches(t.db);
  expect(t.rows('SELECT * FROM ai_cache')).toEqual([]);
  expect(t.rows('SELECT * FROM ai_batch_requests')).toEqual([]);
  // Already processed requests are billed.
  expect(usage(t)).toHaveLength(1);
});

test('Haiku 5.5 prompts over 100K tokens, cached parts included, pay the higher tier', async () => {
  const t = await app();
  const price = priceFor(t.db, 'claude-haiku-5-5');
  const cost = (input: number, cacheRead = 0) => costMicros(price, { input, output: 1000, cacheRead, cacheWrite: 0 });
  expect(cost(100_000)).toBe(100_000 * 0.1 + 500);
  expect(cost(100_001)).toBe(Math.round(100_001 * 0.5 + 2500));
  expect(cost(50_000, 60_000)).toBe(50_000 * 0.5 + 60_000 * 0.05 + 2500);
  // Editing the base price keeps the tier.
  await t.call('/api/anthropic/prices', 'PUT', { model: 'claude-haiku-5-5', inputUsd: 0.2, outputUsd: 1 });
  expect(priceFor(t.db, 'claude-haiku-5-5').long).toMatchObject({ overTokens: 100_000, inputUsd: 0.5 });
  fake.state.responder = () => ({ text: 'x', usage: { input_tokens: 200_000, output_tokens: 1000 } });
  await t.stream('/api/executions', { text: 'hi', model: 'claude-haiku-5-5' });
  expect(usage(t).at(-1)!.cost).toBe(200_000 * 0.5 + 2500);
});
