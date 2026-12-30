import { expect, test } from 'vitest';
import { json, wants } from './fake-anthropic.js';
import { app, disableSeededRules, startFake, userText } from './setup.js';

const fake = await startFake();

async function quiet() {
  const t = await app();
  await disableSeededRules(t.call);
  return t;
}
type App = Awaited<ReturnType<typeof quiet>>;

const pipeline = async (t: App, name: string, trigger: string, steps: unknown[]) => {
  const res = await t.call('/api/postprocessing/pipelines', 'POST', { name, trigger, steps });
  expect(res.status, res.text).toBe(201);
  return res.body.pipeline.id as string;
};
const runs = async (t: App, id: string) =>
  (await t.call(`/api/postprocessing/pipelines/${id}/runs`)).body.runs as {
    status: string;
    error: string | null;
    runNo: number;
    sessionId: string;
    executionId: string | null;
    depth: number;
  }[];

const prompt = async (t: App, title: string, body: string) => (await t.call('/api/prompts', 'POST', { title, body })).body.prompt.id as string;

test('R-10.1, R-10.4: ingest and execution pipelines run once per revision; a manual run is new', async () => {
  const t = await quiet();
  const onIngest = await pipeline(t, 'notes', 'ingest', [{ kind: 'follow_ups' }, { kind: 'create_record', config: { text: 'Seen {{title}}' } }]);
  const onExecution = await pipeline(t, 'after run', 'execution_completed', [{ kind: 'summarise', config: { mode: 'ai' } }]);
  const sessionId = await t.ingest('s1', [{ role: 'user', content: 'TODO: order the parts' }]);
  await t.drain();
  expect(await runs(t, onIngest)).toMatchObject([{ status: 'succeeded', runNo: 0, sessionId }]);
  expect(await runs(t, onExecution)).toEqual([]);
  expect(fake.calls()).toEqual([]);
  expect(t.rows('SELECT kind, body FROM knowledge_records ORDER BY kind')).toEqual([
    { kind: 'follow_up', body: 'order the parts' },
    { kind: 'knowledge', body: 'Seen s1' },
  ]);

  fake.state.responder = (body) => (wants(body).includes('summary') ? json({ summary: 'A short summary' }) : { text: 'Done.' });
  const run = await t.stream('/api/executions', { text: 'Do the thing' });
  await t.drain();
  expect(await runs(t, onExecution)).toMatchObject([{ status: 'succeeded', sessionId: run.execution.sessionId, executionId: run.execution.id }]);
  expect(t.rows("SELECT body FROM knowledge_records WHERE kind = 'summary'")).toEqual([{ body: 'A short summary' }]);

  const manual = await t.call(`/api/postprocessing/pipelines/${onIngest}/run`, 'POST', { sessionId });
  expect(manual.status).toBe(202);
  await t.drain();
  const all = (await runs(t, onIngest)).filter((r) => r.sessionId === sessionId);
  expect(all.map((r) => r.runNo).sort()).toEqual([0, 1]);
  expect(t.rows("SELECT body FROM knowledge_records WHERE kind = 'follow_up'")).toHaveLength(1);
});

test('R-10.4: saving a pipeline again keeps its records: none duplicated, none reopened', async () => {
  const t = await quiet();
  const follow = { kind: 'follow_ups' };
  const record = { kind: 'create_record', config: { text: 'Seen {{title}}' } };
  const id = await pipeline(t, 'notes', 'manual', [follow, record]);
  const sessionId = await t.ingest('s1', [{ role: 'user', content: 'TODO: order the parts' }]);
  const run = async () => {
    expect((await t.call(`/api/postprocessing/pipelines/${id}/run`, 'POST', { sessionId })).status).toBe(202);
    await t.drain();
  };
  const stored = () => t.rows('SELECT kind, body, status FROM knowledge_records ORDER BY kind, body');
  await run();
  t.db.prepare("UPDATE knowledge_records SET status = 'resolved' WHERE kind = 'follow_up'").run();
  const before = stored();
  const save = async (steps: unknown[]) => {
    const res = await t.call(`/api/postprocessing/pipelines/${id}`, 'PUT', { name: 'renamed', trigger: 'manual', steps });
    expect(res.status, res.text).toBe(200);
  };

  await save([follow, record]);
  await run();
  expect(stored()).toEqual(before);

  // Reordered, with a step added in front.
  await save([{ kind: 'summarise' }, record, follow]);
  await run();
  expect(stored().filter((r) => r.kind !== 'summary')).toEqual(before);
});

test('R-10.2: a pipeline that triggers a prompt cannot trigger itself for ever', async () => {
  const t = await quiet();
  const promptId = await prompt(t, 'Again', 'Continue the work');
  const id = await pipeline(t, 'loop', 'ingest', [{ kind: 'trigger_prompt', config: { promptId } }]);
  await t.ingest('seed', [{ role: 'user', content: 'start' }]);
  await t.drain();
  expect(t.rows('SELECT * FROM executions')).toHaveLength(1);
  expect(fake.calls()).toHaveLength(1);
  const failed = (await runs(t, id)).filter((r) => r.status === 'failed');
  expect(failed).toHaveLength(1);
  expect(failed[0]!.error).toMatch(/recursion guard/);
});

/** Rules made after the session exists, started by hand so that only the first one runs by itself. */
async function ruleChain(t: App, length: number, loop: boolean) {
  await t.ingest('chain', [{ role: 'user', content: 'go' }]);
  await t.drain();
  const ids: string[] = [];
  for (let i = 0; i < length; i++) {
    const res = await t.call('/api/rules', 'POST', {
      name: `r${i}`,
      condition: { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' },
      actions: [{ kind: 'notify', title: `r${i}` }],
    });
    ids.push(res.body.id as string);
  }
  for (let i = 0; i < length; i++) {
    const to = ids[i + 1] ?? (loop ? ids[0] : undefined);
    if (!to) continue;
    const rule = (await t.call(`/api/rules/${ids[i]}`)).body;
    const res = await t.call(`/api/rules/${ids[i]}`, 'PUT', { ...rule, actions: [{ kind: 'trigger_rule', ruleId: to }] });
    expect(res.status, res.text).toBe(200);
  }
  expect((await t.call(`/api/rules/${ids[0]}/reprocess`, 'POST', {})).body.queued).toBe(true);
  await t.drain();
  expect(t.rows("SELECT * FROM jobs WHERE status IN ('queued','running')")).toEqual([]);
  return t.rows<{ status: string; error: string | null; depth: number }>('SELECT status, error, depth FROM rule_runs ORDER BY id');
}

test('R-10.2, E8: rules that trigger each other stop and record a failure', async () => {
  const all = await ruleChain(await quiet(), 2, true);
  expect(all).toHaveLength(3);
  expect(all.filter((r) => r.status === 'failed' && /recursion guard/.test(r.error ?? '')).length).toBeGreaterThanOrEqual(1);
});

test('R-10.2: a chain of rules stops after depth 3 and records the refusal', async () => {
  const all = await ruleChain(await quiet(), 6, false);
  // Depths 0 to 3 run; the fifth rule is refused and the sixth is never reached.
  expect(all.filter((r) => r.status === 'succeeded')).toHaveLength(4);
  expect(all.filter((r) => /recursion guard/.test(r.error ?? '')).length).toBeGreaterThanOrEqual(1);
  expect(all).toHaveLength(5);
  expect(Math.max(...all.map((r) => r.depth))).toBeLessThanOrEqual(3);
});

test('R-10.3: a pipeline step that needs the model calls nothing past the spend limit or without a key', async () => {
  const t = await quiet();
  const id = await pipeline(t, 'judge', 'ingest', [{ kind: 'evaluate', config: { criteria: 'accuracy' } }]);
  await t.call('/api/anthropic/settings', 'PUT', { monthlyLimitUsd: 0 });
  await t.ingest('limited', [
    { role: 'user', content: 'x' },
    { role: 'assistant', content: 'y' },
  ]);
  await t.drain();
  await t.call('/api/anthropic/key', 'DELETE');
  await t.ingest('nokey', [{ role: 'user', content: 'x' }]);
  await t.drain();
  expect(fake.calls()).toEqual([]);
  const all = await runs(t, id);
  expect(all.map((r) => r.status)).toEqual(['skipped', 'skipped']);
  expect(all.map((r) => r.error).join(' ')).toMatch(/spend limit/);
  expect(all.map((r) => r.error).join(' ')).toMatch(/API key/);
});

test('R-10.1: evaluate, structured output, detect incomplete, compare outputs and follow-up prompt', async () => {
  const t = await quiet();
  fake.state.responder = (body) => {
    const keys = wants(body);
    if (keys.includes('score')) return json({ score: 8, verdict: 'good' });
    if (keys.includes('risk')) return json({ risk: 'low' });
    if (keys.includes('comparison')) return json({ comparison: 'the second is better' });
    return { text: userText(body).includes('Fill the gaps') ? 'Filled.' : 'Partial answer.' };
  };
  const parent = await t.stream('/api/executions', { text: 'first try' });
  const child = await t.stream('/api/executions', { text: 'second try', parentExecutionId: parent.execution.id });
  await t.drain();
  const fill = await prompt(t, 'Fill', 'Fill the gaps');
  const id = await pipeline(t, 'all', 'manual', [
    { kind: 'evaluate', config: { criteria: 'accuracy' } },
    { kind: 'structured_output', config: { instructions: 'Rate the risk', fields: [{ key: 'risk' }] } },
    { kind: 'detect_incomplete', config: { requirements: ['rollback plan'] } },
    { kind: 'compare_outputs' },
    { kind: 'trigger_prompt', config: { promptId: fill, when: 'incomplete' } },
  ]);
  await t.call(`/api/postprocessing/pipelines/${id}/run`, 'POST', { sessionId: child.execution.sessionId });
  await t.drain();
  expect(await runs(t, id)).toMatchObject([{ status: 'succeeded' }]);
  expect(t.rows('SELECT kind, body FROM knowledge_records ORDER BY kind')).toEqual([
    { kind: 'comparison', body: 'the second is better' },
    { kind: 'evaluation', body: '8/10: good' },
    { kind: 'incomplete_requirement', body: 'Not found in the answers: rollback plan' },
    { kind: 'structured_output', body: '{"risk":"low"}' },
  ]);
  expect(t.rows("SELECT output_text FROM executions WHERE output_text = 'Filled.'")).toHaveLength(1);
});
