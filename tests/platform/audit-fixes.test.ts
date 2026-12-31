import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { backupIfDue } from '../../src/server/backup-schedule.js';
import { normalise } from '../../src/server/collections/service.js';
import { config } from '../../src/server/config.js';
import { createBackup } from '../../src/server/data/index.js';
import { migrate, openDb } from '../../src/server/db.js';
import { enqueue, recoverStaleJobs } from '../../src/server/jobs.js';
import { apiStream } from '../../src/web/api.js';
import { testApp } from '../helpers.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-fix-'));
const cli = (dataDir: string, ...args: string[]) =>
  execFileSync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', ...args], {
    env: { ...process.env, DATA_DIR: dataDir, MIGRATIONS_DIR: config.migrationsDir },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const session = (content: string) => ({
  schema: 'session-export/v1',
  source: { id: 'laptop' },
  mode: 'full',
  session: { external_id: 'e', revision: 1, status: 'active', started_at: '2026-01-01T00:00:00Z' },
  messages: [{ index: 0, role: 'user', content }],
});
type App = Awaited<ReturnType<typeof testApp>>;
const onlyRule = async (app: App, actions: unknown[]) => {
  for (const rule of (await app.call('/api/rules')).body.rules) await app.call(`/api/rules/${rule.id}/enabled`, 'PATCH', { enabled: false });
  const condition = { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' };
  expect((await app.call('/api/rules', 'POST', { name: 'r', condition, actions })).status).toBe(201);
};

afterEach(() => vi.unstubAllGlobals());

describe('text extraction', () => {
  test('a long blank line finishes quickly and CRLF lines still match', async () => {
    const app = await testApp();
    await onlyRule(app, [{ kind: 'extract_decisions_requirements', mode: 'deterministic' }]);
    const started = Date.now();
    await app.call('/api/import', 'POST', session(`decision${' '.repeat(150_000)}\r\r\ndecision: ship it\r\nnext line`));
    await app.drain();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(app.db.prepare('SELECT summary FROM decisions').all()).toEqual([{ summary: 'ship it' }]);
  });
});

describe('records from one rule', () => {
  test('two actions of the same kind both keep their records', async () => {
    const app = await testApp();
    await onlyRule(app, [
      { kind: 'categorize', mode: 'deterministic', categories: ['alpha'] },
      { kind: 'categorize', mode: 'deterministic', categories: ['beta'] },
    ]);
    await app.call('/api/import', 'POST', session('alpha and beta'));
    await app.drain();
    expect((app.db.prepare("SELECT body FROM knowledge_records WHERE kind = 'category' ORDER BY body").all() as { body: string }[]).map((r) => r.body)).toEqual(
      ['alpha', 'beta'],
    );
  });
});

describe('dead jobs', () => {
  test('mark their run failed', async () => {
    const { db } = await testApp();
    db.pragma('foreign_keys = OFF');
    db.prepare(
      `INSERT INTO rule_runs (id, rule_id, rule_version, session_id, session_revision, status, run_no) VALUES ('run', 'r', 1, 's', 1, 'running', 0)`,
    ).run();
    const id = enqueue(db, 'run_rule', { runId: 'run' }, { maxAttempts: 1 })!;
    db.prepare("UPDATE jobs SET status = 'running', attempts = 1, lease_until = '2000-01-01T00:00:00Z' WHERE id = ?").run(id);
    expect(recoverStaleJobs(db)).toBe(1);
    expect(db.prepare("SELECT status FROM rule_runs WHERE id = 'run'").get()).toEqual({ status: 'failed' });
  });
});

describe('dedupe keys', () => {
  test('keep the characters that tell names apart', () => {
    expect(new Set(['C', 'C++', 'C#', '1.5', '15'].map(normalise)).size).toBe(5);
    expect(normalise('Node.js')).toBe(normalise('NodeJS'));
  });
});

describe('references', () => {
  test('a snippet used by a pipeline step cannot be deleted', async () => {
    const { db, call } = await testApp();
    const { snippet } = (await call('/api/snippets', 'POST', { kind: 'instruction', title: 's', body: 'b' })).body;
    db.prepare("INSERT INTO pipelines (id, name, stage, created_at, updated_at) VALUES ('p', 'Clean', 'pre', 't', 't')").run();
    db.prepare("INSERT INTO pipeline_steps (id, pipeline_id, position, kind, config_json) VALUES ('st', 'p', 0, 'apply_snippet', ?)").run(
      JSON.stringify({ snippetId: snippet.id }),
    );
    const refused = await call(`/api/snippets/${snippet.id}`, 'DELETE');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('pipeline "Clean"');
  });
});

describe('stored data', () => {
  test('a successful sign-in does not count towards the lockout', async () => {
    const { app } = await testApp();
    for (let i = 0; i < 12; i++) {
      const res = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', password: 'correct-horse-battery' }),
      });
      expect(res.status).toBe(200);
    }
  });

  test('delete all removes database copies too', async () => {
    const { db, call } = await testApp();
    createBackup(db);
    const copy = path.join(config.dataDir, 'app.db.before-restore-1');
    fs.writeFileSync(copy, 'old');
    expect((await call('/api/data/delete-all', 'POST', { confirm: 'DELETE', password: 'correct-horse-battery' })).status).toBe(200);
    expect(fs.existsSync(copy)).toBe(false);
    expect(fs.existsSync(path.join(config.dataDir, 'backups'))).toBe(false);
  });

  test('a failed automatic backup is notified once', async () => {
    const { db } = await testApp();
    fs.rmSync(path.join(config.dataDir, 'backups'), { recursive: true, force: true });
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(path.join(config.dataDir, 'backups'), 'not a folder');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(backupIfDue(db)).toBeNull();
    expect(backupIfDue(db)).toBeNull();
    fs.rmSync(path.join(config.dataDir, 'backups'));
    expect(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'backup'").get()).toEqual({ n: 1 });
  });

  test('an upgrade keeps a copy of the database from before it', () => {
    const migrations = temp();
    const data = temp();
    fs.writeFileSync(path.join(migrations, '0001.sql'), 'CREATE TABLE a (x);');
    const file = path.join(data, 'x.db');
    const db = openDb(file);
    db.exec('DELETE FROM __migrations');
    migrate(db, migrations);
    fs.writeFileSync(path.join(migrations, '0002.sql'), 'CREATE TABLE b (x);');
    migrate(db, migrations);
    expect(fs.readdirSync(data).filter((f) => f.startsWith('x.db.before-migrate-'))).toHaveLength(1);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });
});

describe('restore', () => {
  test('refuses while the database is open, and keeps revoked tokens revoked', async () => {
    const { db, call } = await testApp();
    await call('/api/tokens', 'POST', { label: 'ci', source: { slug: 'laptop' } });
    const data = temp();
    const file = path.join(config.dataDir, 'backups', createBackup(db));
    cli(data, 'restore', file);
    const live = openDb(path.join(data, 'app.db'));
    live.prepare("UPDATE api_tokens SET revoked_at = '2026-01-02T00:00:00Z'").run();
    live.prepare("UPDATE users SET password_hash = 'changed-since'").run();
    expect(() => cli(data, 'restore', file)).toThrow(/in use/);
    live.close();
    cli(data, 'restore', file);
    const restored = openDb(path.join(data, 'app.db'));
    expect(restored.prepare('SELECT revoked_at FROM api_tokens').all()).toEqual([{ revoked_at: '2026-01-02T00:00:00Z' }]);
    expect(restored.prepare('SELECT COUNT(*) AS n FROM sessions_auth').get()).toEqual({ n: 0 });
    expect(restored.prepare('SELECT password_hash FROM users').all()).toEqual([{ password_hash: 'changed-since' }]);
    restored.close();
  });
});

describe('run stream', () => {
  const stream = (text: string) => vi.stubGlobal('fetch', async () => new Response(text));

  test('fails when it ends before the run is reported done', async () => {
    stream('event: delta\ndata: {"text":"a"}\n\n');
    await expect(apiStream('/x', {}, () => {})).rejects.toThrow(/ended before/);
    stream('event: done\ndata: {}\n\n');
    await expect(apiStream('/x', {}, () => {})).resolves.toBeUndefined();
  });
});
