/** Limits of the roll-up and of repeated references that tests/ai/run9-fixes.test.ts does not reach. */
import { expect, test } from 'vitest';
import { json, wants } from './fake-anthropic.js';
import { app, disableSeededRules, startFake, userText } from './setup.js';

const fake = await startFake();

test('an aggregate keeps the session that triggered it even when it is the oldest', async () => {
  const t = await app();
  await disableSeededRules(t.call);
  const rule = await t.call('/api/rules', 'POST', {
    name: 'r',
    condition: { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' },
    actions: [{ kind: 'aggregate', mode: 'ai' }],
  });
  expect(rule.status, rule.text).toBe(201);
  fake.state.responder = (body) => (wants(body).includes('aggregate') ? json({ aggregate: 'roll-up' }) : { text: 'OK' });
  const big = Array.from({ length: 40 }, () => ({ role: 'user', content: 'x'.repeat(2000) }));
  for (let n = 0; n < 5; n++) {
    await t.ingest(`s${n}`, big);
    await t.drain();
  }
  const id = await t.ingest('old', big);
  t.db.prepare("UPDATE sessions SET started_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
  await t.drain();
  expect(userText(fake.calls().at(-1)!.body)).toContain(id);
  const [run] = t.rows<{ result_json: string }>('SELECT result_json FROM rule_runs WHERE session_id = ?', id);
  expect(JSON.parse(run!.result_json).actions[0].omittedSessions).toBeGreaterThan(0);
});

test('component groups that repeat each other are checked once per depth', async () => {
  const { call } = await app({ key: false });
  const group = async (title: string, components: object[]) => {
    const res = await call('/api/component-groups', 'POST', { title, components });
    expect(res.status, res.text).toBe(201);
    return res.body.group.id as string;
  };
  let previous = await group('g0', [{ id: 'c', kind: 'text', text: 'x' }]);
  for (let depth = 1; depth <= 6; depth++)
    previous = await group(
      `g${depth}`,
      Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, kind: 'group', refId: previous })),
    );
}, 5000);
