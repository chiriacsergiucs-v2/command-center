import { Hono } from 'hono';
import { z } from 'zod';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { getCollection } from '../collections/service.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import * as s from '../prompts/schemas.js';
import { POST_STEP_KINDS, postStepConfigs, postSteps, runManually, stepUsesAi } from './runner.js';

export { pipelineHandler, triggerPipelines } from './runner.js';

const pipeline = z.object({
  name: s.title,
  trigger: z.enum(['ingest', 'execution_completed', 'manual']).default('manual'),
  enabled: z.boolean().default(true),
  steps: z.array(z.object({ kind: z.enum(POST_STEP_KINDS), config: z.unknown().optional() })).max(20),
});

interface Row {
  id: string;
  name: string;
  trigger: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export function postprocessingModules(db: Db): Module[] {
  const app = new Hono<AuthEnv>();
  const toPipeline = (r: Row) => ({
    id: r.id,
    name: r.name,
    trigger: r.trigger,
    enabled: r.enabled === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    steps: postSteps(db, r.id),
  });
  const row = (id: string) => {
    const found = db.prepare("SELECT * FROM pipelines WHERE id = ? AND stage = 'post'").get(id) as Row | undefined;
    if (!found) throw notFound('Pipeline');
    return found;
  };

  const save = (actor: string, id: string, input: z.infer<typeof pipeline>, create: boolean) => {
    const steps = input.steps.map((step) => {
      const config = postStepConfigs[step.kind].parse(step.config ?? {});
      if (step.kind === 'update_collections') getCollection(db, (config as { collection: string }).collection);
      if (step.kind === 'trigger_prompt' && !db.prepare('SELECT 1 FROM prompts WHERE id = ?').get((config as { promptId: string }).promptId)) {
        throw new AppError(422, 'Prompt not found');
      }
      return { kind: step.kind, config, usesAi: stepUsesAi(step.kind, config) };
    });
    db.transaction(() => {
      // Records are owned by step id, so a step that is saved again keeps its own: first an identical one, then one of the same kind.
      const old = create ? [] : postSteps(db, id);
      const take = (match: (o: (typeof old)[number]) => boolean) => {
        const at = old.findIndex(match);
        return at < 0 ? undefined : old.splice(at, 1)[0]!.id;
      };
      const same = steps.map((step) => take((o) => o.kind === step.kind && JSON.stringify(o.config) === JSON.stringify(step.config)));
      const ids = steps.map((step, i) => same[i] ?? take((o) => o.kind === step.kind) ?? newId());
      if (create) {
        db.prepare("INSERT INTO pipelines (id, name, stage, trigger, enabled, created_at, updated_at) VALUES (?,?,'post',?,?,?,?)").run(
          id,
          input.name,
          input.trigger,
          Number(input.enabled),
          now(),
          now(),
        );
      } else {
        row(id);
        db.prepare('UPDATE pipelines SET name = ?, trigger = ?, enabled = ?, updated_at = ? WHERE id = ?').run(
          input.name,
          input.trigger,
          Number(input.enabled),
          now(),
          id,
        );
        db.prepare('DELETE FROM pipeline_steps WHERE pipeline_id = ?').run(id);
      }
      const insert = db.prepare('INSERT INTO pipeline_steps (id, pipeline_id, position, kind, config_json, uses_ai) VALUES (?,?,?,?,?,?)');
      for (const [i, step] of steps.entries()) insert.run(ids[i], id, i, step.kind, JSON.stringify(step.config), Number(step.usesAi));
      audit(db, actor, create ? 'pipeline.create' : 'pipeline.update', 'pipeline', id);
    })();
    return toPipeline(row(id));
  };

  app.get('/pipelines', (c) =>
    c.json({ pipelines: (db.prepare("SELECT * FROM pipelines WHERE stage = 'post' ORDER BY name, id").all() as Row[]).map(toPipeline) }),
  );
  app.get('/pipelines/:id', (c) => c.json({ pipeline: toPipeline(row(c.req.param('id'))) }));
  app.post('/pipelines', async (c) => c.json({ pipeline: save(c.get('userId'), newId(), pipeline.parse(await c.req.json()), true) }, 201));
  app.put('/pipelines/:id', async (c) => c.json({ pipeline: save(c.get('userId'), c.req.param('id'), pipeline.parse(await c.req.json()), false) }));
  app.delete('/pipelines/:id', (c) => {
    const { id } = row(c.req.param('id'));
    db.prepare('DELETE FROM pipelines WHERE id = ?').run(id);
    audit(db, c.get('userId'), 'pipeline.delete', 'pipeline', id);
    return c.json({ ok: true });
  });
  app.post('/pipelines/:id/run', async (c) => {
    const { id } = row(c.req.param('id'));
    const { sessionId } = z.object({ sessionId: s.id }).parse(await c.req.json());
    return c.json({ runId: runManually(db, id, sessionId) }, 202);
  });
  app.get('/pipelines/:id/runs', (c) => {
    const { id } = row(c.req.param('id'));
    return c.json({
      runs: db
        .prepare(
          `SELECT id, session_id AS sessionId, session_revision AS sessionRevision, execution_id AS executionId, run_no AS runNo, depth, status, error,
           started_at AS startedAt, finished_at AS finishedAt FROM pipeline_runs WHERE pipeline_id = ? ORDER BY id DESC LIMIT 100`,
        )
        .all(id),
    });
  });

  return [{ path: 'postprocessing', routes: app }];
}
