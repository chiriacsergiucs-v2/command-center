import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MODELS, sentKey } from './fake-anthropic.js';
import { app, disableSeededRules, KEY, startFake } from './setup.js';

const fake = await startFake();

test('R-12.1: the key is encrypted at rest and never returned, exported or backed up in clear', async () => {
  const t = await app();
  const stored = t.db.prepare("SELECT value_plain, value_encrypted FROM settings WHERE key = 'anthropic_api_key'").get() as {
    value_plain: string | null;
    value_encrypted: Buffer;
  };
  expect(stored.value_plain).toBeNull();
  expect(stored.value_encrypted.includes(Buffer.from(KEY))).toBe(false);
  // AES-256-GCM layout: 12 byte IV, 16 byte tag, ciphertext.
  expect(stored.value_encrypted.length).toBe(12 + 16 + Buffer.byteLength(KEY));

  const state = await t.call('/api/anthropic');
  expect(state.body).toMatchObject({ configured: true });
  expect(state.body.maskedKey).toContain('…');
  for (const route of ['/api/anthropic', '/api/anthropic/models', '/api/data/export', '/api/audit', '/api/dashboard']) {
    expect((await t.call(route)).text, route).not.toContain('0123456789abcdef');
  }
  const backup = await t.call('/api/data/backups', 'POST');
  expect(backup.status).toBe(201);
  const file = fs.readFileSync(path.join(process.env.DATA_DIR!, 'backups', backup.body.name));
  expect(file.includes(Buffer.from(KEY))).toBe(false);
  expect(fs.readFileSync(path.join(process.env.DATA_DIR!, 'master.key'), 'utf8')).not.toContain(KEY);
});

test('R-12.1: test-key sends the saved key and reports a rejected one', async () => {
  const t = await app();
  fake.state.goodKey = KEY;
  const ok = await t.call('/api/anthropic/test', 'POST');
  expect(ok.body).toMatchObject({ ok: true, model: 'claude-opus-5-6', error: null });
  expect(sentKey(fake.calls()[0]!.headers)).toBe(KEY);

  // E12: a rotated key is used by the next call.
  await t.call('/api/anthropic/key', 'PUT', { key: 'sk-ant-wrong-key-000000' });
  const bad = await t.call('/api/anthropic/test', 'POST');
  expect(bad.body.ok).toBe(false);
  expect(bad.body.error).toMatch(/rejected the API key/);
  expect(bad.text).not.toContain('wrong-key-000000');
});

test('R-12.8: no key, a spent monthly limit and the token cap each stop the call before it is made', async () => {
  const t = await app({ key: false });
  expect((await t.stream('/api/executions', { text: 'hello' })).status).toBe(409);
  await t.call('/api/anthropic/key', 'PUT', { key: KEY });

  await t.call('/api/anthropic/settings', 'PUT', { monthlyLimitUsd: 0 });
  expect((await t.stream('/api/executions', { text: 'hello' })).status).toBe(429);
  expect((await t.call('/api/anthropic/test', 'POST')).body.ok).toBe(false);

  await t.call('/api/anthropic/settings', 'PUT', { monthlyLimitUsd: null, tokenCap: 10 });
  const capped = await t.stream('/api/executions', { text: 'x'.repeat(2000) });
  expect(capped.status).toBe(429);
  expect(capped.body.error).toMatch(/token cap/);
  expect(fake.calls()).toEqual([]);
  expect(t.rows('SELECT * FROM executions')).toEqual([]);

  // The cap also bounds the output that may be asked for.
  await t.call('/api/anthropic/settings', 'PUT', { tokenCap: 500 });
  await t.stream('/api/executions', { text: 'short' });
  expect(fake.calls()[0]!.body.max_tokens).toBeLessThan(500);
});

test('E11: unknown model ids are rejected at save and at run; the list is cached', async () => {
  const t = await app();
  const list = await t.call('/api/anthropic/models');
  expect(list.body.models.map((m: { id: string }) => m.id)).toEqual(MODELS);
  await t.call('/api/anthropic/models');
  expect(fake.seen.filter((r) => r.path === '/v1/models')).toHaveLength(1);

  expect((await t.call('/api/anthropic/settings', 'PUT', { defaultModel: 'claude-nope-1' })).status).toBe(422);
  const run = await t.stream('/api/executions', { text: 'hi', model: 'claude-nope-1' });
  expect(run.status).toBe(422);
  expect(run.body.error).toMatch(/Unknown model/);
  expect(fake.calls()).toEqual([]);
});

test('R-9.1, R-9.2, R-9.5: streams deltas, sends the parameters, and records usage, cost and history', async () => {
  const t = await app();
  fake.state.responder = () => ({ chunks: ['Hel', 'lo'], usage: { input_tokens: 1000, output_tokens: 500 } });
  const run = await t.stream('/api/executions', { text: 'Say hello', system: 'Be brief', effort: 'high', temperature: 0.5 });
  expect(run.events.map((e) => e.event)).toEqual(['start', 'delta', 'delta', 'done']);
  expect(
    run.events
      .filter((e) => e.event === 'delta')
      .map((e) => e.data.text)
      .join(''),
  ).toBe('Hello');
  // Opus 5.6: 4 USD input and 20 USD output per million tokens.
  expect(run.execution).toMatchObject({
    status: 'succeeded',
    output: 'Hello',
    inputTokens: 1000,
    outputTokens: 500,
    costUsdMicros: 14_000,
    stopReason: 'end_turn',
  });
  const sent = fake.calls()[0]!.body;
  expect(sent).toMatchObject({ model: 'claude-opus-5-6', system: 'Be brief', output_config: { effort: 'high' } });
  // Temperature only where the model accepts it.
  expect(sent).not.toHaveProperty('temperature');

  const detail = await t.call(`/api/executions/${run.execution.id}`);
  expect(detail.body.messages).toEqual([
    { idx: 0, role: 'user', content: 'Say hello' },
    { idx: 1, role: 'assistant', content: 'Hello' },
  ]);
  expect((await t.call('/api/executions')).body.executions.map((e: { id: string }) => e.id)).toEqual([run.execution.id]);
  expect(t.rows('SELECT purpose, input_tokens, output_tokens, cost_usd_micros FROM api_usage')).toEqual([
    { purpose: 'execution', input_tokens: 1000, output_tokens: 500, cost_usd_micros: 14_000 },
  ]);
  expect((await t.call('/api/anthropic')).body.spentThisMonthUsd).toBeCloseTo(0.014);
});

test('R-9.3: a second turn sends the whole thread and accumulates usage', async () => {
  const t = await app();
  fake.queue.push({ text: 'first answer' }, { text: 'second answer' });
  const first = await t.stream('/api/executions', { text: 'one' });
  const second = await t.stream(`/api/executions/${first.execution.id}/messages`, { content: 'two' });
  expect(second.execution).toMatchObject({ status: 'succeeded', output: 'second answer', inputTokens: 200, outputTokens: 40 });
  expect(fake.calls()[1]!.body.messages).toEqual([
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 'first answer' },
    { role: 'user', content: 'two' },
  ]);
});

test('R-9.2: cancel aborts the call and keeps the partial output', async () => {
  const t = await app();
  fake.state.responder = () => ({ chunks: ['partial words'], hang: true });
  const response = await t.app.request('/api/executions', {
    method: 'POST',
    headers: { cookie: t.cookie, 'x-csrf-token': t.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'long task' }),
  });
  const reader = response.body!.getReader();
  let seen = '';
  while (!seen.includes('partial words')) seen += new TextDecoder().decode((await reader.read()).value);
  const id = /"id":"([^"]+)"/.exec(seen)![1]!;
  expect((await t.call(`/api/executions/${id}`, 'DELETE')).status).toBe(409);
  expect((await t.call(`/api/executions/${id}/cancel`, 'POST')).body).toEqual({ cancelled: true });
  while (!(await reader.read()).done);
  const detail = (await t.call(`/api/executions/${id}`)).body;
  expect(detail.execution).toMatchObject({ status: 'cancelled', output: 'partial words' });
  expect(detail.execution.costUsdMicros).toBeGreaterThan(0);
  expect(detail.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'partial words' });
});

test('E10: a refusal is recorded with its category and not retried', async () => {
  const t = await app();
  fake.state.responder = () => ({ text: 'I will not', stopReason: 'refusal', stopDetails: { type: 'refusal', category: 'cyber' } });
  const run = await t.stream('/api/executions', { text: 'bad thing' });
  expect(run.execution).toMatchObject({ status: 'refused', refusalCategory: 'cyber', stopReason: 'refusal', output: null });
  expect(fake.calls()).toHaveLength(1);
});

test('R-9.4: transient errors are retried, others stop at once', async () => {
  const t = await app();
  fake.queue.push({ status: 429 }, { status: 503 }, { text: 'recovered' });
  expect((await t.stream('/api/executions', { text: 'a' })).execution).toMatchObject({ status: 'succeeded', output: 'recovered' });
  expect(fake.calls()).toHaveLength(3);

  fake.reset();
  fake.state.responder = () => ({ status: 400 });
  const rejected = await t.stream('/api/executions', { text: 'b' });
  expect(rejected.execution.status).toBe('failed');
  expect(rejected.events.map((e) => e.event)).toContain('error');
  expect(fake.calls()).toHaveLength(1);

  fake.reset();
  fake.state.responder = () => ({ status: 500 });
  expect((await t.stream('/api/executions', { text: 'c' })).execution.status).toBe('failed');
  expect(fake.calls()).toHaveLength(4);
});

test('R-9.6: a re-run with modified input is a new execution linked to its parent', async () => {
  const t = await app();
  const parent = await t.stream('/api/executions', { text: 'version one' });
  const child = await t.stream('/api/executions', { text: 'version two', parentExecutionId: parent.execution.id });
  expect(child.execution.id).not.toBe(parent.execution.id);
  expect(child.execution.parentExecutionId).toBe(parent.execution.id);
  expect((await t.call(`/api/executions/${parent.execution.id}`)).body.children).toMatchObject([{ id: child.execution.id, status: 'succeeded' }]);
  expect((await t.stream('/api/executions', { text: 'x', parentExecutionId: 'missing' })).status).toBe(404);
});

test('R-12.4: executions are rate limited per user before any call', async () => {
  const t = await app();
  await disableSeededRules(t.call);
  for (let i = 0; i < 30; i++) expect((await t.stream('/api/executions', { text: `n${i}` })).status).toBe(200);
  expect((await t.stream('/api/executions', { text: 'one too many' })).status).toBe(429);
  expect(fake.calls()).toHaveLength(30);
});

test('R-9.7: an execution becomes a session that deterministic rules process without calling the model', async () => {
  const t = await app();
  await disableSeededRules(t.call);
  await t.call('/api/collections', 'POST', { slug: 'runs', name: 'Runs', fields: [{ key: 'ref', label: 'Ref', type: 'text' }] });
  const rule = await t.call('/api/rules', 'POST', {
    name: 'keep migrations',
    scope: 'execution',
    condition: { type: 'text', target: { kind: 'conversation' }, operator: 'contains', value: 'migration' },
    actions: [{ kind: 'add_item', collection: 'runs', title: 'Run {{title}}', values: { ref: '{{session_ref}}' } }],
  });
  expect(rule.status).toBe(201);
  fake.state.responder = () => ({ text: 'Plan the migration in two steps.' });
  const run = await t.stream('/api/executions', { text: 'How to move the database?' });
  await t.drain();

  const sessionId = run.execution.sessionId;
  const session = (await t.call(`/api/sessions/${sessionId}`)).body;
  expect(JSON.stringify(session)).toContain('Plan the migration');
  const listed = (await t.call('/api/sessions?tag=execution')).body.sessions;
  expect(listed.map((s: { id: string }) => s.id)).toEqual([sessionId]);
  const collections = (await t.call('/api/collections')).body.collections;
  const items = (await t.call(`/api/collections/${collections.find((c: { slug: string }) => c.slug === 'runs').id}/items`)).body.items;
  expect(items).toHaveLength(1);
  expect(items[0].data.ref).toBe(sessionId);
  // R-4.6: deterministic-only rules never call the API (one call: the execution itself).
  expect(fake.calls()).toHaveLength(1);
});

test('R-9.5: cache tokens are counted and an edited price applies to the next call', async () => {
  const t = await app();
  const price = await t.call('/api/anthropic/prices', 'PUT', { model: 'claude-opus-5-6', inputUsd: 10, outputUsd: 30, cacheReadUsd: 1, cacheWriteUsd: 12 });
  expect(price.status, price.text).toBe(200);
  fake.state.responder = () => ({
    text: 'ok',
    usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 },
  });
  const run = await t.stream('/api/executions', { text: 'priced' });
  expect(run.execution).toMatchObject({ cacheReadTokens: 1000, cacheWriteTokens: 200, costUsdMicros: 100 * 10 + 10 * 30 + 1000 * 1 + 200 * 12 });
});

test('R-12.6: running and continuing an execution are audited', async () => {
  const t = await app();
  fake.queue.push({ text: 'one' }, { text: 'two' });
  const first = await t.stream('/api/executions', { text: 'hi' });
  await t.stream(`/api/executions/${first.execution.id}/messages`, { content: 'again' });
  expect(t.rows('SELECT action FROM audit_log WHERE entity_id = ? ORDER BY rowid', first.execution.id)).toEqual([
    { action: 'execution.run' },
    { action: 'execution.continue' },
  ]);
});
