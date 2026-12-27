import { afterEach, describe, expect, test, vi } from 'vitest';
import { openDb } from '../../src/server/db.js';
import { buildServer } from '../../src/server/server.js';
import { testApp } from '../helpers.js';

const email = 'owner@example.com';
const password = 'correct-horse-battery';
const fresh = () => {
  const db = openDb(':memory:');
  const { app } = buildServer(db);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { db, app, post };
};
const actions = (db: ReturnType<typeof openDb>) => (db.prepare('SELECT action FROM audit_log').all() as { action: string }[]).map((r) => r.action);
const cookieOf = (r: Response) => r.headers.get('set-cookie')!.split(';')[0]!;

afterEach(() => vi.useRealTimers());

describe('setup and login', () => {
  test('setup works once, hashes the password and sets a protected cookie', async () => {
    const { db, app, post } = fresh();
    expect(await (await app.request('/api/auth/state')).json()).toMatchObject({ needsSetup: true, user: null });
    const first = await post('/api/auth/setup', { email, password });
    expect(first.status).toBe(201);
    const header = first.headers.get('set-cookie')!;
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Lax/i);
    const user = db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
    expect(user.password_hash).toMatch(/^\$argon2id\$/);
    // The stored session token is a hash, never the cookie value.
    expect(db.prepare('SELECT 1 FROM sessions_auth WHERE token_hash = ?').get(cookieOf(first).split('=')[1])).toBeUndefined();
    const second = await post('/api/auth/setup', { email: 'other@example.com', password });
    expect(second.status).toBe(409);
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
    expect(actions(db)).toContain('auth.setup');
  });

  test('rejects invalid setup input', async () => {
    const { post } = fresh();
    expect((await post('/api/auth/setup', { email: 'nope', password })).status).toBe(422);
    expect((await post('/api/auth/setup', { email, password: 'short' })).status).toBe(422);
  });

  test('login succeeds with the right password and fails with a wrong one', async () => {
    const { db, app, post } = fresh();
    await post('/api/auth/setup', { email, password });
    const wrong = await post('/api/auth/login', { email, password: 'wrong-password-x' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    expect((await post('/api/auth/login', { email: 'who@example.com', password })).status).toBe(401);
    const ok = await post('/api/auth/login', { email: email.toUpperCase(), password });
    expect(ok.status).toBe(200);
    expect((await app.request('/api/collections', { headers: { cookie: cookieOf(ok) } })).status).toBe(200);
    expect(actions(db)).toEqual(expect.arrayContaining(['auth.login', 'auth.login_failed']));
  });

  test('login is rate limited per client and the window resets', async () => {
    const { post } = fresh();
    await post('/api/auth/setup', { email, password });
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let i = 0; i < 10; i++) expect((await post('/api/auth/login', { email, password: 'wrong-password-x' })).status).toBe(401);
    expect((await post('/api/auth/login', { email, password })).status).toBe(429);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await post('/api/auth/login', { email, password })).status).toBe(200);
  });
});

describe('sessions and CSRF', () => {
  test('protected routes need a session', async () => {
    const { app } = await testApp();
    for (const path of ['/api/sessions', '/api/tokens', '/api/jobs', '/api/data/export', '/api/data/audit']) {
      expect((await app.request(path)).status, path).toBe(401);
    }
    expect((await app.request('/api/sessions', { headers: { cookie: 'cc_session=forged' } })).status).toBe(401);
  });

  test('state-changing routes need the CSRF token of this session', async () => {
    const { app, cookie, db } = await testApp();
    const send = (headers: Record<string, string>, path = '/api/tokens') =>
      app.request(path, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ label: 'l', source: { slug: 's' } }),
      });
    expect((await send({})).status).toBe(403);
    expect((await send({ 'x-csrf-token': 'a'.repeat(48) })).status).toBe(403);
    expect((await send({}, '/api/auth/logout')).status).toBe(403);
    expect((await send({}, '/api/data/delete-all')).status).toBe(403);
    expect(db.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()).toEqual({ n: 0 });
  });

  test('an expired session is refused', async () => {
    const { call } = await testApp();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 15 * 24 * 3600_000);
    expect((await call('/api/sessions')).status).toBe(401);
  });

  test('logout ends the session', async () => {
    const { call, db } = await testApp();
    expect((await call('/api/auth/logout', 'POST')).status).toBe(200);
    expect((await call('/api/sessions')).status).toBe(401);
    expect(actions(db)).toContain('auth.logout');
  });

  test('password change verifies the current password and ends other sessions', async () => {
    const { call, app, db } = await testApp();
    const login = (pw: string) =>
      app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: pw }) });
    const other = cookieOf(await login(password));
    expect((await call('/api/auth/password', 'POST', { currentPassword: 'wrong-password-x', newPassword: 'a-new-long-password' })).status).toBe(403);
    expect((await call('/api/auth/password', 'POST', { currentPassword: password, newPassword: 'short' })).status).toBe(422);
    expect((await call('/api/auth/password', 'POST', { currentPassword: password, newPassword: 'a-new-long-password' })).status).toBe(200);
    expect((await app.request('/api/sessions', { headers: { cookie: other } })).status).toBe(401);
    expect((await call('/api/sessions')).status).toBe(200);
    expect((await login(password)).status).toBe(401);
    expect((await login('a-new-long-password')).status).toBe(200);
    expect(actions(db)).toEqual(expect.arrayContaining(['auth.password_change', 'auth.password_change_failed']));
  });
});

describe('audit log', () => {
  test('is append-only, including through REPLACE', async () => {
    const { db } = await testApp();
    const row = db.prepare('SELECT * FROM audit_log LIMIT 1').get() as { id: string; action: string };
    expect(() => db.prepare("UPDATE audit_log SET action = 'x'").run()).toThrow(/append-only/);
    expect(() => db.prepare('DELETE FROM audit_log').run()).toThrow(/append-only/);
    expect(() => db.prepare("INSERT OR REPLACE INTO audit_log (id, at, actor, action) VALUES (?, 'now', 'x', 'x')").run(row.id)).toThrow(/append-only/);
    expect(db.prepare('SELECT action FROM audit_log WHERE id = ?').get(row.id)).toEqual({ action: row.action });
  });

  test('can be read and filtered by action prefix', async () => {
    const { call } = await testApp();
    const all = await call('/api/data/audit?action=auth.');
    expect(all.body.entries.length).toBeGreaterThan(0);
    expect((await call('/api/data/audit?action=%25')).body.entries).toEqual([]);
  });
});
