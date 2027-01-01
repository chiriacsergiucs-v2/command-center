import { type Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { AiProvider } from '../ai.js';
import { purgeAiCache } from '../anthropic/cache.js';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, truncateWal } from '../db.js';
import { AppError } from '../errors.js';
import { deleteSession } from '../ingestion/store.js';
import * as s from '../prompts/schemas.js';
import { rateLimiter } from '../rate-limit.js';
import {
  cancelExecution,
  continueExecution,
  createExecution,
  type ExecutionRow,
  executionInput,
  executionMessages,
  executionRow,
  failExecution,
  recoverExecutions,
  runTurn,
  toExecution,
} from './service.js';

const RUNS_PER_MINUTE = 30;

export function executionModules(db: Db, ai: AiProvider): Module[] {
  recoverExecutions(db);
  const app = new Hono<AuthEnv>();
  const limit = rateLimiter(RUNS_PER_MINUTE, 60_000);

  /** Server-sent events: start, delta, thinking, then done. A closed connection cancels the call. */
  const stream = (c: Context<AuthEnv>, id: string) =>
    streamSSE(c, async (out) => {
      let queue = Promise.resolve();
      const send = (event: string, data: unknown) => {
        queue = queue.then(() => out.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {});
      };
      out.onAbort(() => void cancelExecution(id));
      send('start', { id });
      try {
        const { error } = await runTurn(db, id, {
          onText: (text) => send('delta', { text }),
          onThinking: (text) => send('thinking', { text }),
        });
        if (error) send('error', { message: error });
        send('done', { execution: toExecution(executionRow(db, id)) });
      } catch (e) {
        console.error('execution stream failed', id, (e as Error).message);
        failExecution(db, id);
        send('error', { message: 'The run could not be completed' });
      }
      await queue;
    });

  app.get('/', (c) => {
    const query = z
      .object({
        status: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'refused']).optional(),
        promptId: s.id.optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .parse(c.req.query());
    // A page of full texts can be many megabytes: a list shows the start of the input only.
    const rows = db
      .prepare(
        `SELECT e.id, e.prompt_id, e.prompt_version, e.parent_execution_id, e.pipeline_id, e.model, e.params_json,
         substr(e.original_input, 1, 200) AS original_input, e.status, e.stop_reason, e.refusal_category,
         e.input_tokens, e.output_tokens, e.cache_read_tokens, e.cache_write_tokens, e.cost_usd_micros, e.session_id,
         e.started_at, e.finished_at, p.title AS prompt_title FROM executions e LEFT JOIN prompts p ON p.id = e.prompt_id
       WHERE (@status IS NULL OR e.status = @status) AND (@promptId IS NULL OR e.prompt_id = @promptId)
       ORDER BY e.started_at DESC, e.id DESC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...query, status: query.status ?? null, promptId: query.promptId ?? null }) as (ExecutionRow & { prompt_title: string | null })[];
    const executions = rows.map((r) => {
      const { processedInput, output, ...execution } = toExecution(r);
      return { ...execution, promptTitle: r.prompt_title };
    });
    return c.json({ executions });
  });

  app.post('/', async (c) => {
    const input = executionInput.parse(await c.req.json());
    limit(c.get('userId'));
    const id = await createExecution(db, ai, input);
    audit(db, c.get('userId'), 'execution.run', 'execution', id);
    return stream(c, id);
  });

  app.get('/:id', (c) => {
    const row = executionRow(db, c.req.param('id'));
    return c.json({
      execution: toExecution(row),
      messages: executionMessages(db, row.id),
      transformLog: JSON.parse(row.transform_log_json) as unknown,
      children: db.prepare('SELECT id, status, started_at AS startedAt FROM executions WHERE parent_execution_id = ? ORDER BY started_at').all(row.id),
    });
  });

  app.post('/:id/messages', async (c) => {
    const { content } = z.object({ content: s.body.refine((v) => v.trim().length > 0, 'Write a message') }).parse(await c.req.json());
    const row = executionRow(db, c.req.param('id'));
    limit(c.get('userId'));
    continueExecution(db, row.id, content);
    audit(db, c.get('userId'), 'execution.continue', 'execution', row.id);
    return stream(c, row.id);
  });

  app.post('/:id/cancel', (c) => {
    const row = executionRow(db, c.req.param('id'));
    const cancelled = cancelExecution(row.id);
    if (cancelled) audit(db, c.get('userId'), 'execution.cancel', 'execution', row.id);
    return c.json({ cancelled });
  });

  app.delete('/:id', (c) => {
    const row = executionRow(db, c.req.param('id'));
    if (row.status === 'running') throw new AppError(409, 'Stop the execution first');
    db.transaction(() => {
      // Its input and output also reach answers of unknown origin; the rest goes with its session below.
      purgeAiCache(db, []);
      if (row.session_id) deleteSession(db, row.session_id);
      db.prepare('DELETE FROM executions WHERE id = ?').run(row.id);
      audit(db, c.get('userId'), 'execution.delete', 'execution', row.id);
    })();
    truncateWal(db);
    return c.json({ ok: true });
  });

  return [{ path: 'executions', routes: app }];
}
