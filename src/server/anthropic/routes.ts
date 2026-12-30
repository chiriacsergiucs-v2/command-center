import { Hono } from 'hono';
import { z } from 'zod';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, now } from '../db.js';
import { resumeWaitingPipelines } from '../postprocessing/runner.js';
import { rateLimiter } from '../rate-limit.js';
import { resumeWaiting } from '../rules/engine.js';
import { callModel, knownModel, modelList } from './client.js';
import {
  backgroundModel,
  batchEnabled,
  defaultModel,
  deleteApiKey,
  insertPrice,
  maskKey,
  monthlyLimitUsd,
  pendingBatchMicros,
  prices,
  readApiKey,
  saveApiKey,
  setSetting,
  spentThisMonthMicros,
  tokenCap,
} from './store.js';

const usd = z.number().min(0).max(10_000);

export function anthropicModules(db: Db): Module[] {
  const app = new Hono<AuthEnv>();
  const testLimit = rateLimiter(10, 60_000);

  const state = () => {
    const { key, error } = readApiKey(db);
    return {
      configured: key !== null,
      maskedKey: key ? maskKey(key) : null,
      keyError: error,
      defaultModel: defaultModel(db),
      backgroundModel: backgroundModel(db),
      batchBackground: batchEnabled(db),
      pendingBatchUsd: pendingBatchMicros(db) / 1e6,
      monthlyLimitUsd: monthlyLimitUsd(db),
      tokenCap: tokenCap(db),
      spentThisMonthUsd: spentThisMonthMicros(db) / 1e6,
      prices: prices(db),
    };
  };

  app.get('/', (c) => c.json(state()));
  app.put('/key', async (c) => {
    const { key } = z
      .object({
        key: z
          .string()
          .trim()
          .min(8)
          .max(500)
          .regex(/^[\x21-\x7e]+$/, 'The key contains invalid characters'),
      })
      .parse(await c.req.json());
    db.transaction(() => {
      saveApiKey(db, key);
      audit(db, c.get('userId'), 'anthropic.key_set');
      resumeWaiting(db);
      resumeWaitingPipelines(db);
    })();
    return c.json(state());
  });
  app.delete('/key', (c) => {
    if (deleteApiKey(db)) audit(db, c.get('userId'), 'anthropic.key_delete');
    return c.json(state());
  });
  app.put('/settings', async (c) => {
    const body = z
      .object({
        defaultModel: z.string().min(1).max(100).optional(),
        backgroundModel: z.string().min(1).max(100).optional(),
        batchBackground: z.boolean().optional(),
        monthlyLimitUsd: z.number().min(0).max(1_000_000).nullable().optional(),
        tokenCap: z.int().min(1).max(10_000_000).nullable().optional(),
      })
      .parse(await c.req.json());
    if (body.defaultModel !== undefined) await knownModel(db, body.defaultModel);
    if (body.backgroundModel !== undefined) await knownModel(db, body.backgroundModel);
    db.transaction(() => {
      if (body.defaultModel !== undefined) setSetting(db, 'default_model', body.defaultModel);
      if (body.backgroundModel !== undefined) setSetting(db, 'background_model', body.backgroundModel);
      if (body.batchBackground !== undefined) setSetting(db, 'batch_background', body.batchBackground ? '1' : '0');
      if (body.monthlyLimitUsd !== undefined) setSetting(db, 'monthly_spend_limit_usd', String(body.monthlyLimitUsd ?? 'none'));
      if (body.tokenCap !== undefined) setSetting(db, 'per_execution_token_cap', String(body.tokenCap ?? 'none'));
      audit(db, c.get('userId'), 'anthropic.settings_update', undefined, undefined, body);
    })();
    return c.json(state());
  });
  app.put('/prices', async (c) => {
    const body = z
      .object({ model: z.string().trim().min(1).max(100), inputUsd: usd, outputUsd: usd, cacheReadUsd: usd.optional(), cacheWriteUsd: usd.optional() })
      .parse(await c.req.json());
    insertPrice(db, {
      model: body.model,
      inputUsd: body.inputUsd,
      outputUsd: body.outputUsd,
      effectiveFrom: now(),
      cacheReadUsd: body.cacheReadUsd ?? body.inputUsd * 0.1,
      cacheWriteUsd: body.cacheWriteUsd ?? body.inputUsd * 1.25,
      // Editing the base price keeps the long-prompt tier.
      long: prices(db).find((p) => p.model === body.model)?.long,
    });
    audit(db, c.get('userId'), 'anthropic.price_update', 'price', body.model);
    return c.json(state());
  });
  app.get('/models', async (c) => c.json(await modelList(db, c.req.query('refresh') === '1')));
  app.post('/test', async (c) => {
    testLimit(c.get('userId'));
    const model = defaultModel(db);
    try {
      const result = await callModel(db, { purpose: 'key_test', model, messages: [{ role: 'user', content: 'Reply with OK.' }], maxTokens: 64, effort: 'low' });
      return c.json({ ok: true, model, costUsdMicros: result.costUsdMicros, error: null });
    } catch (e) {
      return c.json({ ok: false, model, costUsdMicros: 0, error: e instanceof Error ? e.message : 'Test failed' });
    }
  });

  return [{ path: 'anthropic', routes: app }];
}
