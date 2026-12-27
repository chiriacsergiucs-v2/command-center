import { Hono } from 'hono';
import { z } from 'zod';
import { AI_STEP_KINDS, PRE_STEP_KINDS } from '../../shared/prompts.js';
import type { AiProvider } from '../ai.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { aiLimit } from '../rate-limit.js';
import { pipelineSteps, preprocess, stepConfigs } from './preprocess.js';
import * as s from './schemas.js';
import { assembleVersion } from './store.js';

const step = z.object({ kind: z.enum(PRE_STEP_KINDS), config: z.unknown().optional(), usesAi: z.boolean().default(false) });
const pipeline = z.object({ name: s.title, enabled: z.boolean().default(true), isDefault: z.boolean().default(false), steps: z.array(step).max(50) });
interface Row {
  id: string;
  name: string;
  enabled: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

/** Preprocessing pipelines, mounted at /preprocessing. */
export function preprocessingRoutes(db: Db, ai: AiProvider) {
  const app = new Hono<AuthEnv>();
  const toPipeline = (r: Row) => ({
    id: r.id,
    name: r.name,
    enabled: r.enabled === 1,
    isDefault: r.is_default === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    steps: pipelineSteps(db, r.id),
  });
  const row = (pipelineId: string) => {
    const found = db.prepare("SELECT * FROM pipelines WHERE id = ? AND stage = 'pre'").get(pipelineId) as Row | undefined;
    if (!found) throw notFound('Pipeline');
    return found;
  };

  const save = (actor: string, pipelineId: string, input: z.infer<typeof pipeline>, create: boolean) => {
    const steps = input.steps.map((item) => {
      if (item.usesAi && !AI_STEP_KINDS.includes(item.kind)) throw new AppError(422, `${item.kind} has no AI-assisted form`);
      return { ...item, config: stepConfigs[item.kind].parse(item.config ?? {}) };
    });
    db.transaction(() => {
      const before = create ? undefined : row(pipelineId);
      if (before?.is_default && !input.isDefault) throw new AppError(409, 'Make another pipeline the default first');
      if (input.isDefault) db.prepare("UPDATE pipelines SET is_default = 0 WHERE stage = 'pre'").run();
      if (create) {
        db.prepare("INSERT INTO pipelines (id, name, stage, enabled, is_default, created_at, updated_at) VALUES (?,?,'pre',?,?,?,?)").run(
          pipelineId,
          input.name,
          Number(input.enabled),
          Number(input.isDefault),
          now(),
          now(),
        );
      } else {
        db.prepare('UPDATE pipelines SET name = ?, enabled = ?, is_default = ?, updated_at = ? WHERE id = ?').run(
          input.name,
          Number(input.enabled),
          Number(input.isDefault),
          now(),
          pipelineId,
        );
        db.prepare('DELETE FROM pipeline_steps WHERE pipeline_id = ?').run(pipelineId);
      }
      const insert = db.prepare('INSERT INTO pipeline_steps (id, pipeline_id, position, kind, config_json, uses_ai) VALUES (?,?,?,?,?,?)');
      for (const [i, item] of steps.entries()) insert.run(newId(), pipelineId, i, item.kind, JSON.stringify(item.config), Number(item.usesAi));
      audit(db, actor, create ? 'pipeline.create' : 'pipeline.update', 'pipeline', pipelineId);
    })();
  };

  app.get('/pipelines', (c) =>
    c.json({ pipelines: (db.prepare("SELECT * FROM pipelines WHERE stage = 'pre' ORDER BY is_default DESC, name").all() as Row[]).map(toPipeline) }),
  );
  app.get('/pipelines/:id', (c) => c.json({ pipeline: toPipeline(row(c.req.param('id'))) }));
  app.post('/pipelines', async (c) => {
    const pipelineId = newId();
    save(c.get('userId'), pipelineId, pipeline.parse(await c.req.json()), true);
    return c.json({ pipeline: toPipeline(row(pipelineId)) }, 201);
  });
  app.put('/pipelines/:id', async (c) => {
    save(c.get('userId'), c.req.param('id'), pipeline.parse(await c.req.json()), false);
    return c.json({ pipeline: toPipeline(row(c.req.param('id'))) });
  });
  app.delete('/pipelines/:id', (c) => {
    if (row(c.req.param('id')).is_default) throw new AppError(409, 'The default pipeline cannot be deleted');
    db.prepare('DELETE FROM pipelines WHERE id = ?').run(c.req.param('id'));
    audit(db, c.get('userId'), 'pipeline.delete', 'pipeline', c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/run', async (c) => {
    aiLimit(db, 'preprocessing');
    const input = z
      .object({
        text: s.body.optional(),
        promptId: s.id.optional(),
        version: z.number().int().min(1).optional(),
        variables: s.values.default({}),
        pipelineId: s.id.nullish(),
        projectRules: z.array(z.string().max(5000)).max(100).optional(),
      })
      .refine((v) => (v.text === undefined) !== (v.promptId === undefined), 'Send either text or promptId')
      .parse(await c.req.json());
    let text = input.text ?? '';
    let protectedTexts: string[] = [];
    if (input.promptId) {
      const assembled = assembleVersion(db, input.promptId, input.version, input.variables);
      if (assembled.errors.length) throw new AppError(422, 'Assembly blocked', { errors: assembled.errors, missing: assembled.missing });
      ({ text, protectedTexts } = assembled);
    }
    return c.json(
      await preprocess(db, ai, {
        text,
        variables: input.variables,
        pipelineId: input.pipelineId ?? undefined,
        projectRules: input.projectRules,
        protectedTexts,
      }),
    );
  });

  return app;
}
