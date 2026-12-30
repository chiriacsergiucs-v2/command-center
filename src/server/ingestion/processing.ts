import { Hono } from 'hono';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import type { Db } from '../db.js';
import { AppError } from '../errors.js';
import { retryJob } from '../jobs.js';

/** Processing history and retry (R-3.12). */
export function processingRoutes(db: Db) {
  const app = new Hono<AuthEnv>();

  app.get('/', (c) => {
    const rows = db
      .prepare(
        `SELECT id, type, status, payload_json, attempts, max_attempts, run_after, last_error, created_at, updated_at
         FROM jobs WHERE status IN ('failed','dead') OR (status = 'queued' AND (attempts > 0 OR last_error IS NOT NULL)) ORDER BY updated_at DESC, id DESC LIMIT 200`,
      )
      .all() as { id: string; payload_json: string }[];
    const attempts = db.prepare('SELECT attempt, started_at, finished_at, outcome, error FROM job_attempts WHERE job_id = ? ORDER BY attempt');
    return c.json({
      jobs: rows.map(({ payload_json, ...job }) => ({ ...job, payload: JSON.parse(payload_json) as unknown, history: attempts.all(job.id) })),
    });
  });

  app.post('/:id/retry', (c) => {
    const id = c.req.param('id');
    db.transaction(() => {
      if (!retryJob(db, id)) throw new AppError(409, 'Only failed or dead jobs can be retried');
      audit(db, c.get('userId'), 'job.retry', 'job', id);
    })();
    return c.json({ ok: true });
  });

  return app;
}
