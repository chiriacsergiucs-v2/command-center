import { Hono } from 'hono';
import { z } from 'zod';
import { ruleSchema, sessionFilterSchema } from '../../shared/rules.js';
import type { AiProvider } from '../ai.js';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, now } from '../db.js';
import { createHandlers, previewRule, reprocess } from './engine.js';
import { createRule, getRule, updateRule } from './store.js';

export const ruleJobHandlers = (db: Db, ai: AiProvider) => createHandlers(db, ai);

export function ruleModules(db: Db, ai: AiProvider): Module[] {
  const app = new Hono<AuthEnv>();

  app.get('/', (c) => {
    const ids = db.prepare('SELECT id FROM rules ORDER BY name, id').all() as { id: string }[];
    const last = db.prepare(
      'SELECT status, error, finished_at AS finishedAt FROM rule_runs WHERE rule_id = ? ORDER BY COALESCE(finished_at, started_at) DESC, id DESC LIMIT 1',
    );
    return c.json({ rules: ids.map(({ id }) => ({ ...getRule(db, id), lastRun: last.get(id) ?? null })), aiAvailable: ai.available() });
  });
  app.post('/', async (c) => {
    const rule = ruleSchema.parse(await c.req.json());
    return c.json(getRule(db, createRule(db, rule, c.get('userId'))), 201);
  });
  app.post('/preview', async (c) => {
    const body = z.object({ rule: ruleSchema, sessionId: z.string() }).parse(await c.req.json());
    return c.json(await previewRule(db, ai, body.rule, body.sessionId));
  });
  app.get('/:id', (c) => c.json(getRule(db, c.req.param('id'))));
  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    const body = z.looseObject({ version: z.unknown().optional() }).parse(await c.req.json());
    const version = z.number().int().optional().parse(body.version);
    updateRule(db, id, ruleSchema.parse(body), c.get('userId'), version);
    return c.json(getRule(db, id));
  });
  app.patch('/:id/enabled', async (c) => {
    const rule = getRule(db, c.req.param('id'));
    const { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json());
    db.prepare('UPDATE rules SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, now(), rule.id);
    audit(db, c.get('userId'), enabled ? 'rule.enable' : 'rule.disable', 'rule', rule.id);
    return c.json(getRule(db, rule.id));
  });
  app.delete('/:id', (c) => {
    const rule = getRule(db, c.req.param('id'));
    db.prepare('DELETE FROM rules WHERE id = ?').run(rule.id);
    audit(db, c.get('userId'), 'rule.delete', 'rule', rule.id);
    return c.json({ ok: true });
  });
  app.get('/:id/versions', (c) => {
    const rows = db
      .prepare('SELECT version, definition_json, created_at AS createdAt FROM rule_versions WHERE rule_id = ? ORDER BY version DESC')
      .all(getRule(db, c.req.param('id')).id) as { version: number; definition_json: string; createdAt: string }[];
    return c.json({ versions: rows.map(({ definition_json, ...v }) => ({ ...v, definition: JSON.parse(definition_json) as unknown })) });
  });
  app.get('/:id/runs', (c) => {
    const rows = db
      .prepare(
        `SELECT id, rule_version AS ruleVersion, session_id AS sessionId, session_revision AS sessionRevision, run_no AS runNo, depth, status,
         result_json, error, started_at AS startedAt, finished_at AS finishedAt FROM rule_runs WHERE rule_id = ? ORDER BY id DESC LIMIT 200`,
      )
      .all(getRule(db, c.req.param('id')).id) as { result_json: string | null }[];
    return c.json({ runs: rows.map(({ result_json, ...r }) => ({ ...r, result: result_json ? (JSON.parse(result_json) as unknown) : null })) });
  });
  app.post('/:id/preview', async (c) => {
    const { sessionId } = z.object({ sessionId: z.string() }).parse(await c.req.json());
    return c.json(await previewRule(db, ai, getRule(db, c.req.param('id')), sessionId));
  });
  app.post('/:id/reprocess', async (c) => {
    const rule = getRule(db, c.req.param('id'));
    const body = z.object({ filter: sessionFilterSchema.default({}), dryRun: z.boolean().default(false) }).parse(await c.req.json());
    const result = reprocess(db, ai, [rule.id], body.filter, body.dryRun);
    if (result.queued) audit(db, c.get('userId'), 'rule.reprocess', 'rule', rule.id, { sessions: result.sessions });
    return c.json(result);
  });

  return [{ path: 'rules', routes: app }];
}
