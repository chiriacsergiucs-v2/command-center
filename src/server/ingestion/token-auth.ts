import type { Context } from 'hono';
import { type Db, now, sha256 } from '../db.js';
import { AppError } from '../errors.js';
import { clientAddress, rateLimiter } from '../rate-limit.js';

const REQUESTS_PER_MINUTE = 120;
const FAILED_AUTH_PER_MINUTE = 20;

export interface ApiToken {
  id: string;
  sourceId: string;
  canWriteItems: boolean;
}

/** Bearer token check and per-token rate limit, shared by every token-authenticated route. */
export function tokenAuth(db: Db): (c: Context) => ApiToken {
  const limit = rateLimiter(REQUESTS_PER_MINUTE, 60_000);
  // Counts failures only, so a guesser cannot lock out a valid token on the same address.
  const failedAuth = rateLimiter(FAILED_AUTH_PER_MINUTE, 60_000);

  return (c) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const token = bearer
      ? (db.prepare('SELECT id, source_id, revoked_at, can_write_items FROM api_tokens WHERE token_hash = ?').get(sha256(bearer)) as
          | { id: string; source_id: string; revoked_at: string | null; can_write_items: number }
          | undefined)
      : undefined;
    if (!token || token.revoked_at) {
      failedAuth(clientAddress(c));
      throw new AppError(401, 'Invalid or revoked token');
    }
    limit(token.id);
    db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), token.id);
    return { id: token.id, sourceId: token.source_id, canWriteItems: token.can_write_items === 1 };
  };
}

export function idempotencyKey(c: Context): string | undefined {
  const key = c.req.header('idempotency-key');
  if (key !== undefined && (key.length === 0 || key.length > 200)) throw new AppError(400, 'Idempotency-Key must be 1-200 characters');
  return key;
}
