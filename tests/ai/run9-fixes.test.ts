import { expect, test, vi } from 'vitest';
import { json, wants } from './fake-anthropic.js';
import { app, disableSeededRules, startFake, userText } from './setup.js';

const fake = await startFake();

async function quiet() {
  const t = await app();
  await disableSeededRules(t.call);
  return t;
}
type App = Awaited<ReturnType<typeof quiet>>;

const always = { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' };
const rule = async (t: App, actions: unknown[], condition: unknown = always) => {
  const res = await t.call('/api/rules', 'POST', { name: 'r', condition, actions });
  expect(res.status, res.text).toBe(201);
  return res.body.id as string;
};
/** Three messages near the per-message limit: more than a model step reads. */
const long = (last: string) => [
  { role: 'user', content: `START ${'a '.repeat(100_000)}` },
  { role: 'user', content: 'b '.repeat(100_000) },
  { role: 'assistant', content: `${'c '.repeat(50_000)}${last}` },
];

test('a required reference field can be supplied by the rule values of an AI extraction', async () => {
  const t = await quiet();
  const create = async (body: object) => {
    const res = await t.call('/api/collections', 'POST', body);
    expect(res.status, res.text).toBe(201);
    return res.body.id as string;
  };
  const vendors = await create({ slug: 'vendors', name: 'Vendors' });
  const vendor = (await t.call(`/api/collections/${vendors}/items`, 'POST', { title: 'Acme' })).body.id as string;
  await create({
    slug: 'parts',
    name: 'Parts',
    fields: [{ key: 'vendor', label: 'Vendor', type: 'reference', required: true, options: { collection: 'vendors' } }],
  });
  await rule(t, [{ kind: 'add_item', mode: 'ai', collection: 'parts', values: { vendor } }]);
  fake.state.responder = () => json({ items: [{ title: 'Bolt', fields: {} }] });
  await t.ingest('s1', [{ role: 'user', content: 'buy a bolt' }]);
  await t.drain();
  expect(t.rows('SELECT status, error FROM rule_runs')).toEqual([{ status: 'succeeded', error: null }]);
  expect(t.rows("SELECT data_json FROM items WHERE title = 'Bolt'")).toEqual([{ data_json: JSON.stringify({ vendor }) }]);
  expect(fake.calls()).toHaveLength(1);
});

test('input over the model limit keeps its end and the run says it was cut', async () => {
  const t = await quiet();
  await rule(t, [{ kind: 'summarize', mode: 'ai' }]);
  const pipeline = await t.call('/api/postprocessing/pipelines', 'POST', {
    name: 'p',
    trigger: 'ingest',
    steps: [{ kind: 'summarise', config: { mode: 'ai', instructions: 'Again' } }],
  });
  expect(pipeline.status).toBe(201);
  fake.state.responder = () => json({ summary: 'short' });
  await t.ingest('s1', long('FINAL-ANSWER'));
  await t.drain();
  const sent = userText(fake.calls()[0]!.body);
  expect(sent).toContain('FINAL-ANSWER');
  expect(sent).toContain('START');
  expect(sent).toMatch(/\[truncated \d+ characters\]/);
  const [run] = t.rows<{ result_json: string }>('SELECT result_json FROM rule_runs');
  expect(JSON.parse(run!.result_json).truncatedCharacters).toBeGreaterThan(0);
  expect(t.rows('SELECT status, error FROM pipeline_runs')).toEqual([
    { status: 'succeeded', error: expect.stringMatching(/^model input was truncated by \d+ characters$/) },
  ]);
});

test('an aggregate records only the sessions it sent to the model', async () => {
  const t = await quiet();
  await rule(t, [{ kind: 'aggregate', mode: 'ai' }]);
  fake.state.responder = (body) => (wants(body).includes('aggregate') ? json({ aggregate: 'roll-up' }) : { text: 'OK' });
  const ids: string[] = [];
  for (let n = 0; n < 7; n++) {
    ids.push(
      await t.ingest(
        `s${n}`,
        Array.from({ length: 50 }, (_, i) => ({ role: 'user', content: i === 49 ? `LAST-${n}` : 'x'.repeat(2000) })),
      ),
    );
    await t.drain();
  }
  const sent = userText(fake.calls().at(-1)!.body);
  expect(sent.length).toBeLessThanOrEqual(400_000);
  expect(sent).toContain('LAST-6');
  const inData = ids.filter((id) => sent.includes(id));
  expect(inData.length).toBeLessThan(7);
  expect(inData).toContain(ids[6]);
  const [record] = t.rows<{ data_json: string }>('SELECT data_json FROM knowledge_records WHERE session_id = ?', ids[6]);
  expect([...JSON.parse(record!.data_json).sessionIds].sort()).toEqual([...inData].sort());
  const [last] = t.rows<{ result_json: string }>('SELECT result_json FROM rule_runs WHERE session_id = ?', ids[6]);
  expect(JSON.parse(last!.result_json).actions).toEqual([{ kind: 'aggregate', sessions: inData.length, omittedSessions: 7 - inData.length }]);
});

test('a prompt run by a rule gets the latest messages of a long conversation, marked as cut', async () => {
  const t = await quiet();
  const prompt = (await t.call('/api/prompts', 'POST', { title: 'p', body: 'Review {{conversation}}' })).body.prompt.id as string;
  await rule(t, [{ kind: 'execute_prompt', promptId: prompt }]);
  await t.ingest('s1', long('FINAL-ANSWER'));
  await t.drain();
  const [run] = t.rows<{ original_input: string }>('SELECT original_input FROM executions');
  expect(run!.original_input).toContain('FINAL-ANSWER');
  expect(run!.original_input).toContain('START');
  expect(run!.original_input).toMatch(/\[truncated \d+ characters\]/);
});

test('a preview with an unusable model answer says why', async () => {
  const t = await quiet();
  const session = await t.ingest('s1', [{ role: 'user', content: 'hello' }]);
  fake.state.responder = () => json({ nonsense: true });
  const res = await t.call('/api/rules/preview', 'POST', {
    sessionId: session,
    rule: {
      name: 'r',
      condition: { type: 'semantic', target: { kind: 'conversation' }, prompt: 'Is it a greeting?' },
      actions: [{ kind: 'categorize', mode: 'deterministic', categories: ['a'] }],
    },
  });
  expect(res.status, res.text).toBe(422);
  expect((res.body as { error: string }).error).toMatch(/Model output failed validation/);
});

test('a batch that cannot be cancelled is logged', async () => {
  const t = await quiet();
  t.db
    .prepare(
      `INSERT INTO ai_batch_requests (key, batch_id, api_key_hash, job_id, purpose, model, reserved_usd_micros, created_at)
       VALUES ('k', 'msgbatch_gone', 'h', 'j', 'rule_ai', 'claude-sonnet-5-6', 1, '2026-01-01T00:00:00Z')`,
    )
    .run();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await t.call('/api/data/delete-all', 'POST', { confirm: 'DELETE', password: 'correct-horse-battery' });
  expect(res.status).toBe(200);
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith('batch cancel failed', 'msgbatch_gone', expect.any(String)));
  log.mockRestore();
});
