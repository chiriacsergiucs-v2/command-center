import { type Context, Hono } from 'hono';
import { ZodError } from 'zod';
import type { AuthEnv } from '../auth.js';
import { type Db, sha256 } from '../db.js';
import { AppError } from '../errors.js';
import { type IngestActor, ingestSession, recordEvent } from './ingest.js';
import { type ApiToken, idempotencyKey, tokenAuth } from './token-auth.js';

/** One token push of a session; refusals are recorded so a failing sender can be diagnosed. */
export async function handlePush(
  db: Db,
  c: Context<AuthEnv>,
  token: ApiToken,
  extra: (payload: unknown) => Pick<IngestActor, 'check' | 'onApplied'> = () => ({}),
) {
  const key = idempotencyKey(c);
  const text = await c.req.text();
  try {
    const payload: unknown = JSON.parse(text);
    const result = ingestSession(db, payload, {
      actor: `token:${token.id}`,
      token: { id: token.id, sourceId: token.sourceId },
      idempotencyKey: key,
      ...extra(payload),
    });
    return c.json(result.body, result.status);
  } catch (error) {
    if (error instanceof ZodError || error instanceof SyntaxError || error instanceof AppError) {
      const reason = error instanceof ZodError ? 'Invalid input' : error.message;
      recordEvent(db, token.id, null, sha256(text), null, 'rejected', { error: reason });
    }
    throw error;
  }
}

export function ingestRoutes(db: Db, authenticate = tokenAuth(db)) {
  const app = new Hono<AuthEnv>();
  app.post('/sessions', (c) => handlePush(db, c, authenticate(c)));
  return app;
}
