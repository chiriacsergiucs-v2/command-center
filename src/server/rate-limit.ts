import { AppError } from './errors.js';

/** Fixed-window limiter held in memory; the app runs as a single process. */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string): void => {
    const at = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= at) hits.delete(k);
    const entry = hits.get(key);
    if (!entry || entry.reset <= at) {
      hits.set(key, { count: 1, reset: at + windowMs });
      return;
    }
    if (++entry.count > limit) throw new AppError(429, 'Too many requests');
  };
}
