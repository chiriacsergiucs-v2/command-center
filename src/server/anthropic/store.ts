import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { type Db, now } from '../db.js';

export const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const DEFAULT_MODEL = 'claude-opus-5-6';
const DEFAULT_MONTHLY_LIMIT_USD = 20;
const DEFAULT_TOKEN_CAP = 200_000;

// ---------- master key (R-12.1): never stored in the database ----------

function masterSecret(): string {
  const file = process.env.APP_MASTER_KEY_FILE;
  if (file) return fs.readFileSync(file, 'utf8').trim();
  if (process.env.APP_MASTER_KEY) return process.env.APP_MASTER_KEY.trim();
  const generated = path.join(config.dataDir, 'master.key');
  if (!fs.existsSync(generated)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    try {
      fs.writeFileSync(generated, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  return fs.readFileSync(generated, 'utf8').trim();
}

const cipherKey = (): Buffer => {
  const secret = masterSecret();
  if (secret.length < 16) throw new Error('The master key must be at least 16 characters');
  return createHash('sha256').update(secret).digest();
};

// ---------- settings ----------

export function getSetting(db: Db, key: string): string | null {
  return (db.prepare('SELECT value_plain AS v FROM settings WHERE key = ?').get(key) as { v: string | null } | undefined)?.v ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value_plain, updated_at) VALUES (?,?,?)
     ON CONFLICT (key) DO UPDATE SET value_plain = excluded.value_plain, value_encrypted = NULL, updated_at = excluded.updated_at`,
  ).run(key, value, now());
}

const API_KEY = 'anthropic_api_key';

export function saveApiKey(db: Db, apiKey: string): void {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(), iv);
  cipher.setAAD(Buffer.from(API_KEY));
  const data = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  db.prepare('DELETE FROM settings WHERE key = ?').run(API_KEY);
  db.prepare('INSERT INTO settings (key, value_encrypted, updated_at) VALUES (?,?,?)').run(API_KEY, Buffer.concat([iv, cipher.getAuthTag(), data]), now());
}

export const deleteApiKey = (db: Db): boolean => db.prepare('DELETE FROM settings WHERE key = ?').run(API_KEY).changes > 0;

/** Read at the start of every call, so rotation applies to the next call (E12). */
export function readApiKey(db: Db): { key: string | null; error: string | null } {
  const row = db.prepare('SELECT value_encrypted AS v FROM settings WHERE key = ?').get(API_KEY) as { v: Buffer | null } | undefined;
  if (!row?.v) return { key: null, error: null };
  try {
    const decipher = createDecipheriv('aes-256-gcm', cipherKey(), row.v.subarray(0, 12));
    decipher.setAAD(Buffer.from(API_KEY));
    decipher.setAuthTag(row.v.subarray(12, 28));
    return { key: Buffer.concat([decipher.update(row.v.subarray(28)), decipher.final()]).toString('utf8'), error: null };
  } catch {
    return { key: null, error: 'The stored key cannot be decrypted with the current master key; enter it again' };
  }
}

export const maskKey = (key: string): string => `${key.slice(0, Math.min(7, Math.floor(key.length / 3)))}…${key.slice(-4)}`;

// ---------- limits ----------

/** null means the limit is switched off; unset means the default. */
function limit(db: Db, key: string, fallback: number): number | null {
  const stored = getSetting(db, key);
  if (stored === null) return fallback;
  const value = Number(stored);
  return stored !== 'none' && Number.isFinite(value) ? value : null;
}
export const monthlyLimitUsd = (db: Db): number | null => limit(db, 'monthly_spend_limit_usd', DEFAULT_MONTHLY_LIMIT_USD);
export const tokenCap = (db: Db): number | null => limit(db, 'per_execution_token_cap', DEFAULT_TOKEN_CAP);
export const defaultModel = (db: Db): string => getSetting(db, 'default_model') ?? DEFAULT_MODEL;

const BACKGROUND_MODEL = 'claude-sonnet-5-6';
/** Used by every AiProvider call; executions keep their own model. */
export const backgroundModel = (db: Db): string => getSetting(db, 'background_model') ?? BACKGROUND_MODEL;
/** Off by default: batch results can take up to 24 hours. */
export const batchEnabled = (db: Db): boolean => getSetting(db, 'batch_background') === '1';

/** Worst-case cost of batches submitted and not yet collected: money that may already be owed. */
export const pendingBatchMicros = (db: Db): number =>
  (db.prepare('SELECT COALESCE(SUM(reserved_usd_micros), 0) AS n FROM ai_batch_requests WHERE error_type IS NULL AND text IS NULL').get() as { n: number }).n;

/** First day of the current month (UTC), from which the spend limit counts. */
export const monthStart = (): string => `${new Date().toISOString().slice(0, 7)}-01`;

export function spentThisMonthMicros(db: Db): number {
  return (db.prepare('SELECT COALESCE(SUM(cost_usd_micros), 0) AS spent FROM api_usage WHERE at >= ?').get(monthStart()) as { spent: number }).spent;
}

// ---------- prices (R-9.5): versioned by effective_from ----------

interface Rates {
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
}
export interface Price extends Rates {
  model: string;
  effectiveFrom: string;
  /** Rates of a request whose whole prompt is over `overTokens`. */
  long?: (Rates & { overTokens: number }) | null;
}

/** USD per million tokens: input, output, cache read. Cache write is 1.25 x input. */
const SEED: [string, number, number, number][] = [
  [DEFAULT_MODEL, 4, 20, 0.2],
  ['claude-opus-5-5', 4, 20, 0.2],
  [BACKGROUND_MODEL, 2, 10, 0.1],
  ['claude-haiku-5-5', 0.1, 0.5, 0.01],
  ['claude-fable-5-2', 8, 40, 0.2],
];
const micros = (usd: number) => Math.round(usd * 1_000_000);
const LONG_TIERS: Record<string, Price['long']> = {
  'claude-haiku-5-5': { overTokens: 100_000, inputUsd: 0.5, outputUsd: 2.5, cacheReadUsd: 0.05, cacheWriteUsd: 0.625 },
};

export function insertPrice(db: Db, p: Price): void {
  const l = p.long;
  db.prepare(
    `INSERT OR REPLACE INTO price_table (model, effective_from, input_per_mtok_usd_micros, output_per_mtok_usd_micros, cache_read_per_mtok_usd_micros, cache_write_per_mtok_usd_micros,
       long_prompt_over_tokens, long_input_per_mtok_usd_micros, long_output_per_mtok_usd_micros, long_cache_read_per_mtok_usd_micros, long_cache_write_per_mtok_usd_micros)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    p.model,
    p.effectiveFrom,
    micros(p.inputUsd),
    micros(p.outputUsd),
    micros(p.cacheReadUsd),
    micros(p.cacheWriteUsd),
    ...(l ? [l.overTokens, micros(l.inputUsd), micros(l.outputUsd), micros(l.cacheReadUsd), micros(l.cacheWriteUsd)] : [null, null, null, null, null]),
  );
}

/** The price in force for each model. Seeds are restored if the table was emptied. */
export function prices(db: Db): Price[] {
  if (!db.prepare('SELECT 1 FROM price_table LIMIT 1').get()) {
    for (const [model, inputUsd, outputUsd, cacheReadUsd] of SEED) {
      const long = LONG_TIERS[model];
      insertPrice(db, { model, effectiveFrom: '1970-01-01T00:00:00.000Z', inputUsd, outputUsd, cacheReadUsd, cacheWriteUsd: inputUsd * 1.25, long });
    }
  }
  const rows = db
    .prepare(
      `SELECT model, effective_from AS effectiveFrom, input_per_mtok_usd_micros / 1e6 AS inputUsd, output_per_mtok_usd_micros / 1e6 AS outputUsd,
       cache_read_per_mtok_usd_micros / 1e6 AS cacheReadUsd, cache_write_per_mtok_usd_micros / 1e6 AS cacheWriteUsd,
       long_prompt_over_tokens AS overTokens, long_input_per_mtok_usd_micros / 1e6 AS longInput, long_output_per_mtok_usd_micros / 1e6 AS longOutput,
       long_cache_read_per_mtok_usd_micros / 1e6 AS longRead, long_cache_write_per_mtok_usd_micros / 1e6 AS longWrite
     FROM price_table p WHERE effective_from = (SELECT MAX(effective_from) FROM price_table q WHERE q.model = p.model AND q.effective_from <= ?)
     ORDER BY model`,
    )
    .all(now()) as (Price & { overTokens: number | null; longInput: number; longOutput: number; longRead: number; longWrite: number })[];
  return rows.map(({ overTokens, longInput, longOutput, longRead, longWrite, ...p }) => ({
    ...p,
    long: overTokens === null ? null : { overTokens, inputUsd: longInput, outputUsd: longOutput, cacheReadUsd: longRead, cacheWriteUsd: longWrite },
  }));
}

/** A model without a price is charged at the dearest one, so it cannot slip under the limit. */
export function priceFor(db: Db, model: string): Price {
  const all = prices(db);
  return all.find((p) => p.model === model) ?? all.find((p) => model.startsWith(`${p.model}-`)) ?? all.reduce((a, b) => (b.outputUsd > a.outputUsd ? b : a));
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const ratesFor = (p: Price, promptTokens: number): Rates => (p.long && promptTokens > p.long.overTokens ? p.long : p);

/** Batch requests are billed at half price. */
export const BATCH_FACTOR = 0.5;

/** USD per million tokens times tokens is micro-USD. The prompt length, cached parts included, picks the tier. */
export function costMicros(p: Price, u: Usage, factor = 1): number {
  const r = ratesFor(p, u.input + u.cacheRead + u.cacheWrite);
  return Math.round((u.input * r.inputUsd + u.output * r.outputUsd + u.cacheRead * r.cacheReadUsd + u.cacheWrite * r.cacheWriteUsd) * factor);
}
