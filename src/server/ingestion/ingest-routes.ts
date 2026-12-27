import { Hono } from 'hono';
import { ZodError } from 'zod';
import type { AuthEnv } from '../auth.js';
import { now, sha256, type Db } from '../db.js';
import { AppError } from '../errors.js';
import { clientAddress, rateLimiter } from '../rate-limit.js';
import { ingestSession, recordEvent } from './ingest.js';

const REQUESTS_PER_MINUTE = 120;
const FAILED_AUTH_PER_MINUTE = 20;

export function ingestRoutes(db: Db) {
  const app = new Hono<AuthEnv>();
  const limit = rateLimiter(REQUESTS_PER_MINUTE, 60_000);
  // Counts failures only, so a guesser cannot lock out a valid token on the same address.
  const failedAuth = rateLimiter(FAILED_AUTH_PER_MINUTE, 60_000);

  app.post('/sessions', async (c) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const token = bearer
      ? (db.prepare('SELECT id, source_id, revoked_at FROM api_tokens WHERE token_hash = ?').get(sha256(bearer)) as
          | { id: string; source_id: string; revoked_at: string | null }
          | undefined)
      : undefined;
    if (!token || token.revoked_at) {
      failedAuth(clientAddress(c));
      throw new AppError(401, 'Invalid or revoked token');
    }
    limit(token.id);
    db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), token.id);

    const key = c.req.header('idempotency-key');
    if (key !== undefined && (key.length === 0 || key.length > 200)) throw new AppError(400, 'Idempotency-Key must be 1-200 characters');
    const text = await c.req.text();
    try {
      const result = ingestSession(db, JSON.parse(text), {
        actor: `token:${token.id}`,
        token: { id: token.id, sourceId: token.source_id },
        idempotencyKey: key,
      });
      return c.json(result.body, result.status);
    } catch (error) {
      if (error instanceof ZodError || error instanceof SyntaxError || error instanceof AppError) {
        const reason = error instanceof ZodError ? 'Invalid input' : error.message;
        recordEvent(db, token.id, null, sha256(text), null, 'rejected', { error: reason });
      }
      throw error;
    }
  });

  return app;
}
