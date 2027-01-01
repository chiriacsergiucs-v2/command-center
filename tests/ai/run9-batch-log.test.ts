/** Best-effort batch calls that fail must be logged: a batch left behind is billed, or keeps its data. */
import { afterEach, expect, test, vi } from 'vitest';
import { pollBatches } from '../../src/server/anthropic/batch.js';
import { json } from './fake-anthropic.js';
import { app, disableSeededRules, startFake } from './setup.js';

const fake = await startFake();
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function batching() {
  const t = await app();
  await disableSeededRules(t.call);
  fake.state.responder = () => json({ summary: 'short' });
  const rule = await t.call('/api/rules', 'POST', {
    name: 'sum',
    condition: { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' },
    actions: [{ kind: 'summarize', mode: 'ai' }],
  });
  expect(rule.status, rule.text).toBe(201);
  await t.call('/api/anthropic/settings', 'PUT', { batchBackground: true });
  await t.ingest('s1', [{ role: 'user', content: 'hello' }]);
  return t;
}

const real = globalThis.fetch;
/** The real fetch, except that `refuse` picks requests the API answers with an error. */
const failing = (refuse: (method: string, url: string) => boolean, after?: (method: string, url: string) => void) =>
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (refuse(method, url))
      return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'refused' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const response = await real(input, init);
    after?.(method, url);
    return response;
  });

test('a collected batch that cannot be deleted at the provider is logged, and its result still counts', async () => {
  const t = await batching();
  await t.drain();
  fake.finishBatches();
  failing((method) => method === 'DELETE');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await pollBatches(t.db);
  expect(log).toHaveBeenCalledWith('batch delete failed', 'msgbatch_1', expect.any(String));
  expect(t.rows('SELECT error_type FROM ai_batch_requests WHERE text IS NOT NULL')).toHaveLength(1);
});

test('a batch submitted while everything was deleted, and not cancellable, is logged', async () => {
  const t = await batching();
  failing(
    (_, url) => url.endsWith('/cancel'),
    (method, url) => {
      // The row goes away between the submission and its confirmation.
      if (method === 'POST' && url.endsWith('/v1/messages/batches')) t.db.prepare('DELETE FROM ai_batch_requests').run();
    },
  );
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await t.drain();
  expect(log).toHaveBeenCalledWith('batch cancel failed', 'msgbatch_1', expect.any(String));
});
