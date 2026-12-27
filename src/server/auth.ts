import { randomBytes, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { audit } from './audit.js';
import { config } from './config.js';
import { newId, now, sha256, type Db } from './db.js';
import { AppError } from './errors.js';
import { rateLimiter } from './rate-limit.js';

export type AuthEnv = { Variables: { userId: string } };

const COOKIE = 'cc_session';
const TTL_MS = 14 * 24 * 3600 * 1000;
const credentials = z.object({ email: z.string().trim().toLowerCase().max(200).regex(/^[^\s@]+@[^\s@]+$/), password: z.string().min(10).max(200) });

interface SessionRow { id: string; user_id: string; csrf_token: string; expires_at: string }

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
    newId(), userId, sha256(token), csrf, new Date(Date.now() + TTL_MS).toISOString(), at, at,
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
  const client = (c: Context) => (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress ?? 'local';
  const hasUser = () => (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n > 0;

  app.get('/state', (c) => {
    const session = findSession(db, c);
    const user = session ? (db.prepare('SELECT id, email, timezone FROM users WHERE id = ?').get(session.user_id) as object) : null;
    return c.json({ needsSetup: !hasUser(), user, csrfToken: session?.csrf_token ?? null });
  });

  app.post('/setup', async (c) => {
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

  app.post('/login', async (c) => {
    limit(`login:${client(c)}`);
    const body = credentials.parse(await c.req.json());
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(body.email) as { id: string; password_hash: string } | undefined;
    if (!user || !(await argon2.verify(user.password_hash, body.password))) {
      audit(db, 'system', 'auth.login_failed');
      throw new AppError(401, 'Wrong email or password');
    }
    audit(db, user.id, 'auth.login', 'user', user.id);
    return c.json({ csrfToken: startSession(db, c, user.id) });
  });

  app.post('/logout', requireAuth(db), (c) => {
    db.prepare('DELETE FROM sessions_auth WHERE token_hash = ?').run(sha256(getCookie(c, COOKIE) ?? ''));
    deleteCookie(c, COOKIE, { path: '/' });
    audit(db, c.get('userId'), 'auth.logout');
    return c.json({ ok: true });
  });

  return app;
}
