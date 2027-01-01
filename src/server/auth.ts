import { randomBytes, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { audit } from './audit.js';
import { config } from './config.js';
import { type Db, newId, now, sha256 } from './db.js';
import { AppError } from './errors.js';
import { clientAddress as client, rateLimiter } from './rate-limit.js';

export type AuthEnv = { Variables: { userId: string } };

const COOKIE = 'cc_session';
const TTL_MS = 14 * 24 * 3600 * 1000;
const credentials = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .regex(/^[^\s@]+@[^\s@]+$/),
  password: z.string().min(10).max(200),
});

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Another site can post plain text without asking first, but not JSON: required where there is no CSRF token yet. */
const requireJson: MiddlewareHandler = async (c, next) => {
  if (c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    throw new AppError(415, 'Content-Type must be application/json');
  await next();
};

interface SessionRow {
  id: string;
  user_id: string;
  csrf_token: string;
  expires_at: string;
}

function findSession(db: Db, c: Context): SessionRow | undefined {
  const token = getCookie(c, COOKIE);
  if (!token) return undefined;
  const row = db.prepare('SELECT id, user_id, csrf_token, expires_at FROM sessions_auth WHERE token_hash = ?').get(sha256(token)) as SessionRow | undefined;
  return row && row.expires_at > now() ? row : undefined;
}

function startSession(db: Db, c: Context, userId: string): string {
  const token = randomBytes(32).toString('hex');
  const csrf = randomBytes(24).toString('hex');
  const at = now();
  db.prepare('DELETE FROM sessions_auth WHERE expires_at <= ?').run(at);
  db.prepare('INSERT INTO sessions_auth (id, user_id, token_hash, csrf_token, expires_at, created_at, last_seen_at) VALUES (?,?,?,?,?,?,?)').run(
    newId(),
    userId,
    sha256(token),
    csrf,
    new Date(Date.now() + TTL_MS).toISOString(),
    at,
    at,
  );
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: config.secureCookies, path: '/', maxAge: TTL_MS / 1000 });
  return csrf;
}

/** Cookie auth plus CSRF header check on every state-changing request. */
export function requireAuth(db: Db): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const session = findSession(db, c);
    if (!session) throw new AppError(401, 'Sign in required');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const sent = Buffer.from(c.req.header('x-csrf-token') ?? '');
      const expected = Buffer.from(session.csrf_token);
      if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) throw new AppError(403, 'Invalid CSRF token');
    }
    c.set('userId', session.user_id);
    await next();
  };
}

export function authRoutes(db: Db, onFirstUser: (userId: string) => void) {
  const app = new Hono<AuthEnv>();
  const limit = rateLimiter(10, 15 * 60_000);
  const decoy = argon2.hash(randomBytes(32).toString('hex'), { type: argon2.argon2id });
  const hasUser = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n > 0;

  app.get('/state', (c) => {
    const session = findSession(db, c);
    const user = session ? (db.prepare('SELECT id, email, timezone FROM users WHERE id = ?').get(session.user_id) as object) : null;
    return c.json({ needsSetup: !hasUser(), user, csrfToken: session?.csrf_token ?? null });
  });

  app.post('/setup', requireJson, async (c) => {
    limit(`setup:${client(c)}`);
    const body = credentials.parse(await c.req.json());
    const hash = await argon2.hash(body.password, { type: argon2.argon2id });
    const id = newId();
    db.transaction(() => {
      if (hasUser()) throw new AppError(409, 'Setup already completed');
      db.prepare('INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?,?,?,?,?)').run(id, body.email, hash, now(), now());
      onFirstUser(id);
      audit(db, id, 'auth.setup', 'user', id);
    })();
    return c.json({ csrfToken: startSession(db, c, id) }, 201);
  });

  app.post('/login', requireJson, async (c) => {
    limit(`login:${client(c)}`);
    const body = credentials.parse(await c.req.json());
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(body.email) as { id: string; password_hash: string } | undefined;
    // An unknown email costs the same time, so the answer does not say whether it is the owner's.
    const matches = await argon2.verify(user?.password_hash ?? (await decoy), body.password);
    if (!user || !matches) {
      audit(db, 'system', 'auth.login_failed');
      throw new AppError(401, 'Wrong email or password');
    }
    // Only failures add up: a successful sign-in must not count towards a lockout.
    limit.clear(`login:${client(c)}`);
    audit(db, user.id, 'auth.login', 'user', user.id);
    return c.json({ csrfToken: startSession(db, c, user.id) });
  });

  app.post('/password', requireAuth(db), async (c) => {
    const userId = c.get('userId');
    limit(`password:${client(c)}`);
    const body = z.object({ currentPassword: z.string().max(200), newPassword: credentials.shape.password }).parse(await c.req.json());
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string };
    if (!(await argon2.verify(user.password_hash, body.currentPassword))) {
      audit(db, userId, 'auth.password_change_failed', 'user', userId);
      throw new AppError(403, 'Wrong current password');
    }
    const hash = await argon2.hash(body.newPassword, { type: argon2.argon2id });
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, now(), userId);
      db.prepare('DELETE FROM sessions_auth WHERE user_id = ? AND token_hash <> ?').run(userId, sha256(getCookie(c, COOKIE) ?? ''));
      audit(db, userId, 'auth.password_change', 'user', userId);
    })();
    return c.json({ ok: true });
  });

  app.put('/timezone', requireAuth(db), async (c) => {
    const userId = c.get('userId');
    const { timezone } = z.object({ timezone: z.string().max(100).refine(isTimeZone, 'Unknown time zone') }).parse(await c.req.json());
    db.transaction(() => {
      db.prepare('UPDATE users SET timezone = ?, updated_at = ? WHERE id = ?').run(timezone, now(), userId);
      audit(db, userId, 'account.timezone_update', 'user', userId, { timezone });
    })();
    return c.json({ timezone });
  });

  app.post('/logout', requireAuth(db), (c) => {
    db.prepare('DELETE FROM sessions_auth WHERE token_hash = ?').run(sha256(getCookie(c, COOKIE) ?? ''));
    deleteCookie(c, COOKIE, { path: '/' });
    audit(db, c.get('userId'), 'auth.logout');
    return c.json({ ok: true });
  });

  return app;
}
