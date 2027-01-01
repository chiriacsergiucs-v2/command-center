import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { config } from '../../src/server/config.js';
import { createBackup } from '../../src/server/data/index.js';
import type { Db } from '../../src/server/db.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;
const password = 'correct-horse-battery';
const email = 'owner@example.com';

const session = (external: string, contents: string[]) => ({
  schema: 'session-export/v1',
  source: { id: 'laptop' },
  mode: 'full',
  session: { external_id: external, revision: 1, status: 'active', started_at: '2026-01-01T00:00:00Z' },
  messages: contents.map((content, index) => ({ index, role: 'user', content })),
});
const importSession = async (app: App, external: string, contents: string[]) => {
  const res = await app.call('/api/import', 'POST', session(external, contents));
  expect(res.status, res.text).toBeLessThan(300);
};
const onlyRule = async (app: App, condition: unknown, actions: unknown[], scope = 'any') => {
  for (const rule of (await app.call('/api/rules')).body.rules) await app.call(`/api/rules/${rule.id}/enabled`, 'PATCH', { enabled: false });
  const res = await app.call('/api/rules', 'POST', { name: 'r', scope, condition, actions });
  expect(res.status, res.text).toBe(201);
  return res.body.id as string;
};
const always = { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' };
const category = { kind: 'categorize', mode: 'deterministic', categories: ['a'] };

afterEach(() => {
  config.trustProxy = false;
  vi.restoreAllMocks();
});

describe('regular expressions', () => {
  test('a condition finds text past the first 100,000 characters', async () => {
    const app = await testApp();
    await onlyRule(app, { type: 'text', target: { kind: 'conversation' }, operator: 'regex', value: 'FINAL-DECISION' }, [category]);
    await importSession(app, 'e', ['a '.repeat(60_000), 'FINAL-DECISION']);
    await app.drain();
    expect(app.db.prepare('SELECT body FROM knowledge_records').all()).toEqual([{ body: 'a' }]);
  });

  test('the steps of one pipeline run share one time budget', async () => {
    const app = await testApp();
    await onlyRule(app, always, [category]);
    const res = await app.call('/api/postprocessing/pipelines', 'POST', {
      name: 'p',
      trigger: 'manual',
      steps: [{ kind: 'extract', config: { target: 'entities', pattern: 'x(\\d+)' } }],
    });
    await importSession(
      app,
      'e',
      Array.from({ length: 20 }, (_, i) => `x${i}`),
    );
    await app.drain();
    const id = (app.db.prepare('SELECT id FROM sessions').get() as { id: string }).id;
    // Each match seems to take 100 ms: the budget of 500 ms is spent after a few messages.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 100;
      return clock;
    });
    await app.call(`/api/postprocessing/pipelines/${res.body.pipeline.id}/run`, 'POST', { sessionId: id });
    await app.drain();
    expect(app.db.prepare('SELECT status, error FROM pipeline_runs').all()).toEqual([
      { status: 'failed', error: 'Regular expression took too long; simplify the pattern' },
    ]);
  });

  test('tidying a long run of spaces is quick', async () => {
    const app = await testApp();
    const started = Date.now();
    const res = await app.call('/api/preprocessing/run', 'POST', { text: `a${' '.repeat(150_000)}b  \nc` });
    expect(res.status, res.text).toBe(200);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.text).toContain('b\\nc');
  });
});

describe('nested templates', () => {
  test('are checked once each, when saved and when imported', async () => {
    const { call } = await testApp();
    let previous = (await call('/api/prompts', 'POST', { title: 't0', body: 'x' })).body.prompt.id as string;
    let top = previous;
    for (let depth = 1; depth <= 6; depth++) {
      const components = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, kind: 'template', refId: previous }));
      const res = await call('/api/prompts', 'POST', { title: `t${depth}`, components });
      expect(res.status, res.text).toBe(201);
      previous = top = res.body.prompt.id;
    }
    const all = (await call('/api/prompts')).body.prompts.map((p: { id: string }) => p.id);
    expect(all).toContain(top);
    const file = (await call(`/api/prompts/export?ids=${all.join(',')}`)).body;
    const imported = await call('/api/prompts/import', 'POST', file);
    expect(imported.status, imported.text).toBeLessThan(300);
  }, 5000);
});

describe('sign-in', () => {
  const login = (app: App['app'], pass: string, headers: Record<string, string>) =>
    app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ email, password: pass }) });
  const json = { 'content-type': 'application/json' };

  test('setup and login refuse a body a foreign page could post without asking', async () => {
    const { app } = await testApp();
    const plain = { 'content-type': 'text/plain' };
    expect((await login(app, password, plain)).status).toBe(415);
    expect((await app.request('/api/auth/setup', { method: 'POST', headers: plain, body: '{}' })).status).toBe(415);
    expect((await login(app, password, { 'content-type': 'application/json; charset=utf-8' })).status).toBe(200);
  });

  test('the forwarded address counts only behind a trusted proxy', async () => {
    const { app } = await testApp();
    const from = (chain: string) => ({ ...json, 'x-forwarded-for': chain });
    for (let i = 0; i < 10; i++) await login(app, 'wrong-password-x', from(`10.0.0.${i}`));
    expect((await login(app, password, from('10.0.0.99'))).status).toBe(429);

    config.trustProxy = true;
    // The client can write the first entries; the proxy adds the last.
    for (let i = 0; i < 10; i++) await login(app, 'wrong-password-x', from(`9.9.9.${i}, 192.0.2.1`));
    expect((await login(app, password, from('192.0.2.1'))).status).toBe(429);
    expect((await login(app, password, from('192.0.2.1, 192.0.2.2'))).status).toBe(200);
  });
});

describe('data', () => {
  test('a wrong password on delete-all is audited', async () => {
    const { db, call } = await testApp();
    expect((await call('/api/data/delete-all', 'POST', { confirm: 'DELETE', password: 'wrong-password-x' })).status).toBe(403);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'auth.password_confirm_failed'").get()).toEqual({ n: 1 });
  });

  test('the export leaves out the hash of the API key', async () => {
    const { db, call } = await testApp();
    db.prepare(
      `INSERT INTO ai_batch_requests (key, api_key_hash, job_id, purpose, model, reserved_usd_micros, created_at)
       VALUES ('k', 'HASH', 'j', 'rule_ai', 'm', 1, 't')`,
    ).run();
    const rows = (await call('/api/data/export')).body.tables.ai_batch_requests;
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('api_key_hash');
  });

  test('a failed backup leaves no partial file', () => {
    const dir = path.join(config.dataDir, 'backups');
    fs.rmSync(dir, { recursive: true, force: true });
    const full = {
      prepare: () => ({
        run: (file: string) => {
          fs.writeFileSync(file, 'half');
          throw new Error('disk full');
        },
      }),
    } as unknown as Db;
    expect(() => createBackup(full)).toThrow('disk full');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test('pages carry form-action and base-uri', async () => {
    const { app } = await testApp();
    const policy = (await app.request('/healthz')).headers.get('content-security-policy');
    expect(policy).toContain("form-action 'self'");
    expect(policy).toContain("base-uri 'none'");
  });

  test('foreign keys that deletes follow are indexed', async () => {
    const { db } = await testApp();
    const columns = [
      ['item_sources', 'rule_run_id'],
      ['claims', 'rule_run_id'],
      ['knowledge_records', 'rule_run_id'],
      ['jobs', 'parent_job_id'],
      ['items', 'merged_into_id'],
      ['decisions', 'decided_claim_id'],
      ['contradictions', 'claim_b_id'],
    ];
    for (const [table, column] of columns) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM ${table} WHERE ${column} = ?`).all('x') as { detail: string }[];
      expect(plan.map((p) => p.detail).join(), `${table}.${column}`).toMatch(/USING (COVERING )?INDEX/);
    }
  });
});

describe('large lists', () => {
  test('the execution history cuts the input and leaves out the other texts', async () => {
    const { db, call } = await testApp();
    db.prepare(
      `INSERT INTO executions (id, model, params_json, original_input, processed_input, output_text, status, started_at)
       VALUES ('x', 'm', '{}', ?, ?, ?, 'succeeded', '2026-01-01T00:00:00Z')`,
    ).run('i'.repeat(5000), 'p'.repeat(5000), 'o'.repeat(5000));
    const [row] = (await call('/api/executions')).body.executions;
    expect(row.originalInput).toBe('i'.repeat(200));
    expect(row).not.toHaveProperty('processedInput');
    expect(row).not.toHaveProperty('output');
    expect((await call('/api/executions/x')).body.execution.output).toHaveLength(5000);
  });

  test('reprocess queues runs in scope without reading any message', async () => {
    const app = await testApp();
    const any = await onlyRule(app, always, [category]);
    const onExecutions = await app.call('/api/rules', 'POST', { name: 'x', scope: 'execution', condition: always, actions: [category] });
    await importSession(app, 'e', ['hello']);
    await app.drain();
    await app.call(`/api/rules/${any}/reprocess`, 'POST', {});
    await app.call(`/api/rules/${onExecutions.body.id}/reprocess`, 'POST', {});
    const queries = vi.spyOn(app.db, 'prepare');
    // The two reprocess jobs run first; the run they queue reads the session.
    await app.worker.runNext();
    await app.worker.runNext();
    expect(queries.mock.calls.map(([sql]) => sql).filter((sql) => /FROM messages/.test(sql))).toEqual([]);
    queries.mockRestore();
    await app.drain();
    expect(app.db.prepare('SELECT rule_id AS id, COUNT(*) AS n FROM rule_runs GROUP BY rule_id').all()).toEqual([{ id: any, n: 2 }]);
  });
});
