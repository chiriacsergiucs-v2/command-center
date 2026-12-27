import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { saveApiKey, setSetting } from '../../src/server/anthropic/store.js';
import { config } from '../../src/server/config.js';
import { createBackup, listBackups } from '../../src/server/data/index.js';
import { migrate, openDb } from '../../src/server/db.js';
import { testApp } from '../helpers.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-data-'));
const backupFile = (name: string) => path.join(config.dataDir, 'backups', name);
const cli = (dataDir: string, ...args: string[]) =>
  execFileSync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', ...args], {
    env: { ...process.env, DATA_DIR: dataDir, MIGRATIONS_DIR: config.migrationsDir },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const emails = (file: string) => {
  const db = openDb(file);
  const rows = db.prepare('SELECT email FROM users').all();
  db.close();
  return rows;
};

describe('export (R-12.9)', () => {
  test('includes the data and non-secret settings but no credential material', async () => {
    const { db, call } = await testApp();
    const { token } = (await call('/api/tokens', 'POST', { label: 'ci', source: { slug: 'laptop' } })).body;
    saveApiKey(db, 'sk-ant-api03-very-secret-value-1234');
    setSetting(db, 'monthly_spend_limit_usd', '7');
    const secrets = db
      .prepare(
        'SELECT password_hash AS v FROM users UNION SELECT token_hash FROM api_tokens UNION SELECT token_hash FROM sessions_auth UNION SELECT csrf_token FROM sessions_auth',
      )
      .all() as { v: string }[];
    const encrypted = (db.prepare("SELECT value_encrypted AS v FROM settings WHERE key = 'anthropic_api_key'").get() as { v: Buffer }).v;
    const result = await call('/api/data/export');
    expect(result.status).toBe(200);
    for (const secret of [token, 'very-secret', ...secrets.map((s) => s.v), encrypted.toString('base64'), 'value_encrypted', 'anthropic_api_key']) {
      expect(result.text).not.toContain(secret);
    }
    expect(result.body.tables.users[0].email).toBe('owner@example.com');
    expect(result.body.tables.settings).toContainEqual(expect.objectContaining({ key: 'monthly_spend_limit_usd', value_plain: '7' }));
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'data.export'").get()).toEqual({ n: 1 });
  });
});

describe('delete all (R-12.9)', () => {
  test('needs the password and confirmation, wipes data but keeps the audit trail, then allows setup again', async () => {
    const { db, app, call } = await testApp();
    await call('/api/tokens', 'POST', { label: 'ci', source: { slug: 'laptop' } });
    await call('/api/import', 'POST', {
      schema: 'session-export/v1',
      source: { id: 'laptop' },
      mode: 'full',
      session: { external_id: 'e', revision: 1, status: 'active', started_at: '2026-01-01T00:00:00Z' },
      messages: [{ index: 0, role: 'user', content: 'private text' }],
    });
    saveApiKey(db, 'sk-ant-api03-very-secret-value-1234');
    expect((await call('/api/data/delete-all', 'POST', { confirm: 'DELETE', password: 'wrong-password-x' })).status).toBe(403);
    expect((await call('/api/data/delete-all', 'POST', { password: 'correct-horse-battery' })).status).toBe(422);
    expect((await call('/api/data/delete-all', 'POST', { confirm: 'DELETE', password: 'correct-horse-battery' })).status).toBe(200);
    for (const table of ['users', 'sessions_auth', 'settings', 'api_tokens', 'sources', 'sessions', 'messages', 'collections', 'jobs', 'search_fts']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'account.delete'").get()).toEqual({ n: 1 });
    expect((await call('/api/sessions')).status).toBe(401);
    const again = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'new@example.com', password: 'correct-horse-battery' }),
    });
    expect(again.status).toBe(201);
  });
});

describe('backup and restore (R-12.10, E22, E23)', () => {
  test('API creates, lists and downloads backups, refusing other names', async () => {
    const { call } = await testApp();
    const made = await call('/api/data/backups', 'POST');
    expect(made.status).toBe(201);
    expect(made.body.name).toMatch(/^app-\d{8}-\d{6}(-\d+)?\.db$/);
    expect((await call('/api/data/backups')).body.backups.map((b: { name: string }) => b.name)).toContain(made.body.name);
    const download = (name: string, password = 'correct-horse-battery') => call(`/api/data/backups/${name}`, 'POST', { password });
    expect((await download(made.body.name)).text.startsWith('SQLite format 3')).toBe(true);
    // The password is asked again: a signed-in browser alone gets nothing.
    expect((await download(made.body.name, 'wrong-password-x')).status).toBe(403);
    expect((await call(`/api/data/backups/${made.body.name}`)).text).not.toContain('SQLite format 3');
    expect((await download('..%2Fapp.db')).status).toBe(404);
    expect((await download('master.key')).status).toBe(404);
  });

  test('keeps the last 14 backups', async () => {
    const { db } = await testApp();
    fs.mkdirSync(path.join(config.dataDir, 'backups'), { recursive: true });
    for (let i = 10; i < 30; i++) fs.writeFileSync(backupFile(`app-200001${i}-000000.db`), '');
    const name = createBackup(db);
    const names = listBackups().map((b) => b.name);
    expect(names).toHaveLength(14);
    expect(names).toContain(name);
    expect(names).not.toContain('app-20000110-000000.db');
  });

  test('restore swaps in a verified backup and keeps the previous database, including uncheckpointed writes', async () => {
    const { db } = await testApp();
    const file = backupFile(createBackup(db));
    const dir = temp();
    const old = openDb(path.join(dir, 'app.db'));
    old.prepare("INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES ('u','old@example.com','x','t','t')").run();
    // Simulates a server that stopped without checkpointing: the row lives only in the WAL.
    const crashed = temp();
    for (const name of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, name), path.join(crashed, name));
    old.close();

    cli(crashed, 'restore', file);

    expect(emails(path.join(crashed, 'app.db'))).toEqual([{ email: 'owner@example.com' }]);
    const kept = fs.readdirSync(crashed).find((f) => /^app\.db\.before-restore-\d+$/.test(f))!;
    expect(emails(path.join(crashed, kept))).toEqual([{ email: 'old@example.com' }]);
  });

  test.each([
    ['a damaged file', (file: string) => fs.writeFileSync(file, 'not a database at all'.repeat(100))],
    ['a newer schema (E23)', (file: string) => edit(file, "INSERT INTO __migrations VALUES ('9999_future.sql','x','t')")],
    ['a changed migration checksum', (file: string) => edit(file, "UPDATE __migrations SET checksum = 'changed'")],
  ])('restore refuses %s without touching the current database', async (_name, damage) => {
    const { db } = await testApp();
    const file = backupFile(createBackup(db));
    damage(file);
    const dir = temp();
    const current = openDb(path.join(dir, 'app.db'));
    current.prepare("INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES ('u','old@example.com','x','t','t')").run();
    current.close();
    expect(() => cli(dir, 'restore', file)).toThrow();
    expect(emails(path.join(dir, 'app.db'))).toEqual([{ email: 'old@example.com' }]);
  });
});

function edit(file: string, sql: string) {
  const db = openDb(':memory:');
  db.prepare('ATTACH ? AS b').run(file);
  db.exec(sql.replace('__migrations', 'b.__migrations'));
  db.exec('DETACH b');
  db.close();
}

describe('migrations', () => {
  test('refuse a changed or unknown migration, and apply only new ones', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, '0001.sql'), 'CREATE TABLE a (x);');
    const db = openDb(':memory:');
    db.exec('DELETE FROM __migrations');
    migrate(db, dir);
    migrate(db, dir);
    fs.writeFileSync(path.join(dir, '0002.sql'), 'CREATE TABLE b (x);');
    migrate(db, dir);
    expect(db.prepare('SELECT name FROM __migrations ORDER BY name').all()).toEqual([{ name: '0001.sql' }, { name: '0002.sql' }]);
    fs.writeFileSync(path.join(dir, '0001.sql'), 'CREATE TABLE a (x, y);');
    expect(() => migrate(db, dir)).toThrow(/changed/);
    fs.rmSync(path.join(dir, '0001.sql'));
    expect(() => migrate(db, dir)).toThrow(/newer/);
  });

  test('a failing migration is rolled back whole', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, '0001.sql'), 'CREATE TABLE half (x); CREATE TABLE half (x);');
    const db = openDb(':memory:');
    db.exec('DELETE FROM __migrations');
    expect(() => migrate(db, dir)).toThrow();
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'half'").get()).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM __migrations').get()).toEqual({ n: 0 });
  });
});
