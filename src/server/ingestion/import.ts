import { Hono } from 'hono';
import type { AuthEnv } from '../auth.js';
import type { Db } from '../db.js';
import { ingestSession } from './ingest.js';

/** Manual import (R-3.10): one session-export/v1 document per request. */
export function importRoutes(db: Db) {
  const app = new Hono<AuthEnv>();

  app.post('/', async (c) => {
    const result = ingestSession(db, await c.req.json(), { actor: c.get('userId'), manual: true });
    return c.json(result.body, result.status);
  });

  return app;
}
