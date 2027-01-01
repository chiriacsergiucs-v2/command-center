import type { Context } from 'hono';
import { config } from './config.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';

/** Fixed-window limiter held in memory; the app runs as a single process. */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  const take = (key: string): void => {
    const at = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= at) hits.delete(k);
    const entry = hits.get(key);
    if (!entry || entry.reset <= at) {
      hits.set(key, { count: 1, reset: at + windowMs });
      return;
    }
    if (++entry.count > limit) throw new AppError(429, 'Too many requests');
  };
  /** Forgets a key, for example after a successful sign-in. */
  return Object.assign(take, { clear: (key: string) => void hits.delete(key) });
}

export function clientAddress(c: Context): string {
  // The last hop is the one the proxy added; earlier ones came from the client.
  const forwarded = config.trustProxy ? c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() : undefined;
  return forwarded || ((c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming?.socket?.remoteAddress ?? 'local');
}

const AI_PER_MINUTE = 30;
const aiLimits = new WeakMap<Db, ReturnType<typeof rateLimiter>>();

/** Routes that can spend money, limited per kind. */
export function aiLimit(db: Db, bucket: string): void {
  let limit = aiLimits.get(db);
  if (!limit) {
    limit = rateLimiter(AI_PER_MINUTE, 60_000);
    aiLimits.set(db, limit);
  }
  limit(bucket);
}
