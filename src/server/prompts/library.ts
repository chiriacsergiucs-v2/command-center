import { Hono } from 'hono';
import { z } from 'zod';
import { compose } from '../../shared/compose.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { ftsQuery, removeDoc } from '../search.js';
import * as s from './schemas.js';
import { carrySpans, diffParts } from './spans.js';
import {
  assembleVersion,
  assertNotReferenced,
  createPrompt,
  getVersion,
  indexPrompt,
  library,
  type PromptRow,
  promptRow,
  saveVersion,
  setTags,
  toPrompt,
  usedBy,
} from './store.js';
import { exportFile, exportPrompts, importPrompts } from './transfer.js';

const versionNumber = z.coerce.number().int().min(1);
const meta = z.object({
  title: s.title,
  category: s.category.optional(),
  tags: s.tags.optional(),
  favourite: z.boolean().optional(),
  isTemplate: z.boolean().optional(),
});
const content = z.object({
  body: s.body.optional(),
  components: s.components.optional(),
  variables: s.variables.optional(),
  protectedSpans: s.spans.optional(),
  changeSummary: z.string().max(500).nullish(),
});

export function promptRoutes(db: Db) {
  const app = new Hono<AuthEnv>();
  const detail = (promptId: string) => ({ prompt: toPrompt(db, promptRow(db, promptId)), version: getVersion(db, promptId) });

  app.get('/', (c) => {
    const { q, category, tag, favourite, template } = c.req.query();
    const match = ftsQuery(q ?? '');
    const where = ['1=1'];
    const params: Record<string, unknown> = {};
    if (match) {
      where.push("id IN (SELECT ref_id FROM search_fts WHERE kind = 'prompt' AND search_fts MATCH @match)");
      params.match = match;
    }
    if (category) {
      where.push('category = @category');
      params.category = category;
    }
    if (tag) {
      where.push('id IN (SELECT prompt_id FROM prompt_tags WHERE tag = @tag)');
      params.tag = tag;
    }
    if (favourite !== undefined) {
      where.push('favourite = @favourite');
      params.favourite = favourite === 'true' ? 1 : 0;
    }
    if (template !== undefined) {
      where.push('is_template = @template');
      params.template = template === 'true' ? 1 : 0;
    }
    const rows = db.prepare(`SELECT * FROM prompts WHERE ${where.join(' AND ')} ORDER BY favourite DESC, updated_at DESC`).all(params) as PromptRow[];
    return c.json({ prompts: rows.map((r) => toPrompt(db, r)) });
  });

  app.get('/facets', (c) =>
    c.json({
      categories: (db.prepare('SELECT DISTINCT category FROM prompts WHERE category IS NOT NULL ORDER BY category').all() as { category: string }[]).map(
        (r) => r.category,
      ),
      tags: (db.prepare('SELECT DISTINCT tag FROM prompt_tags ORDER BY tag').all() as { tag: string }[]).map((r) => r.tag),
    }),
  );

  app.post('/', async (c) => {
    const input = meta.extend(content.shape).parse(await c.req.json());
    const promptId = createPrompt(db, c.get('userId'), input);
    return c.json(detail(promptId), 201);
  });

  app.get('/export', (c) => {
    const ids = c.req.query('ids')?.split(',').filter(Boolean);
    const file = exportPrompts(db, ids);
    audit(db, c.get('userId'), 'prompt.export', 'prompt', undefined, { count: file.prompts.length });
    c.header('content-disposition', 'attachment; filename="prompts.json"');
    return c.json(file);
  });

  app.post('/import', async (c) => c.json({ ids: importPrompts(db, c.get('userId'), exportFile.parse(await c.req.json())) }, 201));

  /** Live preview of an unsaved composition. */
  app.post('/compose', async (c) => {
    const input = z.object({ components: s.components, variables: s.values.default({}), declared: s.variables.default([]) }).parse(await c.req.json());
    return c.json(compose(input.components, input.variables, library(db), input.declared));
  });

  app.get('/:id', (c) => c.json(detail(c.req.param('id'))));

  app.patch('/:id', async (c) => {
    const input = meta.partial().parse(await c.req.json());
    const promptId = c.req.param('id');
    db.transaction(() => {
      const p = promptRow(db, promptId);
      db.prepare('UPDATE prompts SET title = ?, category = ?, favourite = ?, is_template = ?, updated_at = ? WHERE id = ?').run(
        input.title ?? p.title,
        input.category === undefined ? p.category : input.category || null,
        input.favourite === undefined ? p.favourite : Number(input.favourite),
        input.isTemplate === undefined ? p.is_template : Number(input.isTemplate),
        now(),
        promptId,
      );
      if (input.tags) setTags(db, promptId, input.tags);
      indexPrompt(db, promptId);
      audit(db, c.get('userId'), 'prompt.update_details', 'prompt', promptId);
    })();
    return c.json(detail(promptId));
  });

  app.delete('/:id', (c) => {
    const promptId = c.req.param('id');
    promptRow(db, promptId);
    const users = usedBy(db, promptId);
    if (users.length) throw new AppError(409, 'Prompt is nested in other prompts', { usedBy: users });
    db.transaction(() => {
      assertNotReferenced(db, promptId, 'Prompt');
      db.prepare('DELETE FROM prompts WHERE id = ?').run(promptId);
      removeDoc(db, 'prompt', promptId);
      audit(db, c.get('userId'), 'prompt.delete', 'prompt', promptId);
    })();
    return c.json({ ok: true });
  });

  app.get('/:id/versions', (c) => {
    promptRow(db, c.req.param('id'));
    const rows = db
      .prepare('SELECT version, parent_version, change_summary, created_at FROM prompt_versions WHERE prompt_id = ? ORDER BY version DESC')
      .all(c.req.param('id')) as { version: number; parent_version: number | null; change_summary: string | null; created_at: string }[];
    return c.json({
      versions: rows.map((r) => ({ version: r.version, parentVersion: r.parent_version, changeSummary: r.change_summary, createdAt: r.created_at })),
    });
  });

  app.get('/:id/versions/:version', (c) => c.json({ version: getVersion(db, c.req.param('id'), versionNumber.parse(c.req.param('version'))) }));

  app.post('/:id/versions', async (c) => {
    const input = content.extend({ baseVersion: z.number().int().min(1), unlock: z.array(s.span).max(200).optional() }).parse(await c.req.json());
    return c.json({ version: saveVersion(db, c.get('userId'), c.req.param('id'), input.baseVersion, input) }, 201);
  });

  app.get('/:id/compare', (c) => {
    const q = z.object({ from: versionNumber, to: versionNumber }).parse(c.req.query());
    const from = getVersion(db, c.req.param('id'), q.from);
    const to = getVersion(db, c.req.param('id'), q.to);
    return c.json({ from, to, diff: diffParts(from.body, to.body) });
  });

  app.post('/:id/rollback', async (c) => {
    const input = z.object({ version: z.number().int().min(1), unlock: z.boolean().default(false) }).parse(await c.req.json());
    const promptId = c.req.param('id');
    const current = getVersion(db, promptId);
    const target = getVersion(db, promptId, input.version);
    // With unlock, only the protections that block this rollback are lifted.
    const unlock = input.unlock
      ? current.protectedSpans.filter((span) => {
          try {
            carrySpans(current.body, [span], target.body, target.protectedSpans);
            return false;
          } catch {
            return true;
          }
        })
      : [];
    const version = saveVersion(
      db,
      c.get('userId'),
      promptId,
      current.version,
      {
        body: target.body,
        snapshotBody: target.body,
        components: target.components,
        variables: target.variables,
        protectedSpans: target.protectedSpans,
        unlock,
        changeSummary: `Rolled back to version ${input.version}`,
      },
      'prompt.rollback',
    );
    return c.json({ version }, 201);
  });

  app.post('/:id/duplicate', async (c) => {
    const input = z.object({ title: s.title.optional(), isTemplate: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
    const source = promptRow(db, c.req.param('id'));
    const version = getVersion(db, source.id);
    const promptId = createPrompt(db, c.get('userId'), {
      title: input.title ?? `${source.title} (copy)`.slice(0, 200),
      category: source.category,
      tags: toPrompt(db, source).tags,
      isTemplate: input.isTemplate,
      body: version.body,
      snapshotBody: version.body,
      components: version.components,
      variables: version.variables,
      protectedSpans: version.protectedSpans,
      changeSummary: `Copied from ${source.title}`.slice(0, 500),
    });
    return c.json(detail(promptId), 201);
  });

  app.post('/:id/assemble', async (c) => {
    const input = z.object({ version: z.number().int().min(1).optional(), variables: s.values.default({}) }).parse(await c.req.json());
    const result = assembleVersion(db, c.req.param('id'), input.version, input.variables);
    if (result.errors.length) throw new AppError(422, 'Assembly blocked', { errors: result.errors, missing: result.missing, warnings: result.warnings });
    return c.json(result);
  });

  app.get('/:id/executions', (c) => {
    if (!db.prepare('SELECT 1 FROM prompts WHERE id = ?').get(c.req.param('id'))) throw notFound('Prompt');
    const executions = db
      .prepare(
        `SELECT id, prompt_version AS promptVersion, model, status, started_at AS startedAt, finished_at AS finishedAt, cost_usd_micros AS costUsdMicros
       FROM executions WHERE prompt_id = ? ORDER BY started_at DESC LIMIT 100`,
      )
      .all(c.req.param('id'));
    return c.json({ executions });
  });

  return app;
}
