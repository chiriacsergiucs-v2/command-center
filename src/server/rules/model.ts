import type { z } from 'zod';
import type { AiProvider, AiRequest } from '../ai.js';
import type { Db } from '../db.js';
import { PermanentError } from '../jobs.js';

export const WAITING = 'waiting for API key';
const MAX_DATA = 400_000;

/** Raised when a model call cannot be made; the run is recorded as skipped and can be reprocessed. */
export class Skip extends Error {}

/** Spend guard (R-10.3): checked before every call. */
function guard(db: Db, ai: AiProvider, data: string): void {
  if (!ai.available()) throw new Skip(WAITING);
  const setting = (key: string) => Number((db.prepare('SELECT value_plain AS v FROM settings WHERE key = ?').get(key) as { v: string | null } | undefined)?.v ?? NaN);
  const limit = setting('monthly_spend_limit_usd');
  if (Number.isFinite(limit)) {
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    const { spent } = db.prepare('SELECT COALESCE(SUM(cost_usd_micros), 0) AS spent FROM api_usage WHERE at >= ?').get(month) as { spent: number };
    if (spent >= limit * 1_000_000) throw new Skip('monthly spend limit reached');
  }
  const cap = setting('per_execution_token_cap');
  if (cap > 0 && data.length / 4 > cap) throw new Skip('input exceeds the per-run token budget');
}

/** Model JSON is validated before use; one retry carries the validation error (E9). */
export async function askJson<T>(
  db: Db, ai: AiProvider, request: AiRequest, jsonSchema: Record<string, unknown>, parse: (raw: unknown) => T,
): Promise<T> {
  let data = request.data.slice(0, MAX_DATA);
  for (let attempt = 1; ; attempt++) {
    guard(db, ai, data);
    const raw = await ai.generateJson({ ...request, data }, jsonSchema);
    try {
      return parse(raw);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      const details = JSON.stringify((e as { details?: unknown }).details ?? '');
      if (attempt >= 2) throw new PermanentError(`Model output failed validation: ${why.slice(0, 500)} ${details.slice(0, 500)}`);
      // The error can echo model output, so it travels with the data, not the instructions.
      data = `${data}\n\nPrevious answer was rejected by validation:\n${why.slice(0, 1000)} ${details.slice(0, 1000)}`;
    }
  }
}

export const parseWith = <T>(schema: z.ZodType<T>) => (raw: unknown): T => schema.parse(raw);
