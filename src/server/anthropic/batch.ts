/**
 * Message Batches (half price) for background work, one request per batch. A job submits, is
 * deferred, and takes the collected answer when it runs again. Collection is independent of the
 * jobs, so a batch is accounted for even if its job is gone.
 */

import Anthropic from '@anthropic-ai/sdk';
import { AiBlocked, AiRefused } from '../ai.js';
import { type Db, now, sha256 } from '../db.js';
import { Deferred } from '../jobs.js';
import { type Answer, merge, purgeAiCache, type Sources, toJson } from './cache.js';
import { CallFailed, client, describe, type ModelCall, messageParams, preflight, recordUsage, textOf, usageOf } from './client.js';
import { BATCH_FACTOR, costMicros, NO_USAGE, pendingBatchMicros, priceFor, readApiKey } from './store.js';

const RECHECK_MS = 60_000;
/** Results are gone from the API after 29 days. */
const LOST_MS = 29 * 24 * 3600 * 1000;
/** How long after an unconfirmed submission the batch list is taken as complete. */
const SETTLE_MS = 10 * 60_000;
const CLOCK_SKEW_MS = 3600 * 1000;

interface Row {
  key: string;
  batch_id: string | null;
  api_key_hash: string;
  job_id: string;
  purpose: ModelCall['purpose'];
  model: string;
  reserved_usd_micros: number;
  error_type: string | null;
  text: string | null;
  stop_reason: string | null;
  refusal_category: string | null;
  discard: number;
  sources_json: string | null;
  created_at: string;
}

const submitting = new WeakMap<Db, Set<string>>();
const inFlight = (db: Db) => {
  let set = submitting.get(db);
  if (!set) {
    set = new Set();
    submitting.set(db, set);
  }
  return set;
};

const waiting = () => new Deferred(RECHECK_MS, 'waiting for batch results');
const drop = (db: Db, key: string) => db.prepare('DELETE FROM ai_batch_requests WHERE key = ?').run(key);
/** Best-effort calls: a batch left behind keeps running, billed, or keeps its data at the provider, so say which. */
const logFailed = (what: 'cancel' | 'delete', batchId: string) => (e: unknown) => console.error(`batch ${what} failed`, batchId, describe(e).message);

/** The outcome is unknown, so the worst case is counted: the spend limit must not be overshot. */
function charge(db: Db, row: Pick<Row, 'key' | 'purpose' | 'model' | 'reserved_usd_micros'>): void {
  db.transaction(() => {
    if (drop(db, row.key).changes) recordUsage(db, row, NO_USAGE, row.reserved_usd_micros, { batch: true });
  })();
}

/**
 * What became of an earlier submission of this request: its answer (which the caller now owns), or
 * null if there is none. Throws while it is running and when it ended without a message.
 */
export function takeBatch(db: Db, key: string, sources: Sources, newerThan = ''): (Answer & { jobId: string; sources: string | null }) | null {
  const row = db.prepare('SELECT * FROM ai_batch_requests WHERE key = ?').get(key) as Row | undefined;
  if (!row) return null;
  if (row.text === null && !row.error_type) {
    // This input's sessions count too: deleting one of them must drop the answer.
    db.prepare('UPDATE ai_batch_requests SET sources_json = ? WHERE key = ?').run(merge(row.sources_json, sources), key);
    throw waiting();
  }
  drop(db, key);
  if (row.text !== null) {
    if (row.created_at <= newerThan) return null;
    return { text: row.text, stopReason: row.stop_reason, refusalCategory: row.refusal_category, jobId: row.job_id, sources: row.sources_json };
  }
  if (row.error_type === 'invalid_request_error') throw new AiRefused('The batch request was rejected as invalid');
  // Server error, expiry or cancellation: not billed, and the job's retry submits it again.
  throw new CallFailed(502, `The batch request ended without an answer: ${row.error_type}`, NO_USAGE, 0);
}

/** A rejection the API sends before it accepts anything. Everything else may have created the batch. */
const refused = (e: unknown): boolean =>
  e instanceof Anthropic.APIError && typeof e.status === 'number' && e.status < 500 && e.status !== 408 && e.status !== 409;

/** Always throws: Deferred once submitted. */
export async function submitBatch(db: Db, key: string, call: ModelCall, jobId: string, sources: Sources): Promise<never> {
  let fit: ReturnType<typeof preflight>;
  try {
    fit = preflight(db, call, BATCH_FACTOR);
  } catch (e) {
    // Pending reservations are far above what batches usually cost: wait for them instead of skipping the work.
    if (e instanceof AiBlocked && e.message.includes('Monthly spend limit') && pendingBatchMicros(db) > 0)
      throw new Deferred(RECHECK_MS, 'waiting for pending batches to free the budget');
    throw e;
  }
  const { key: apiKey, maxTokens, worstCase } = fit;
  const params = messageParams(db, call, maxTokens);
  // Stored before the request: the reservation holds and nothing else submits the same key.
  db.prepare(
    `INSERT INTO ai_batch_requests (key, api_key_hash, job_id, purpose, model, reserved_usd_micros, sources_json, created_at) VALUES (?,?,?,?,?,?,?,?)`,
  ).run(key, sha256(apiKey), jobId, call.purpose, call.model, worstCase(params.max_tokens), toJson(sources), now());
  inFlight(db).add(key);
  try {
    // No SDK retries: a repeated POST could create a second batch.
    const api = client(apiKey, { maxRetries: 0, timeout: 60_000 });
    const batch = await api.messages.batches.create({ requests: [{ custom_id: key, params }] });
    // All data was deleted meanwhile: nothing should be processed.
    if (!db.prepare('UPDATE ai_batch_requests SET batch_id = ? WHERE key = ?').run(batch.id, key).changes) {
      await api.messages.batches.cancel(batch.id).catch(logFailed('cancel', batch.id));
    }
  } catch (e) {
    // Otherwise the row stays, reserved and unconfirmed, until the batch list settles it.
    if (refused(e)) {
      drop(db, key);
      const { status, message } = describe(e);
      throw new CallFailed(status, message, NO_USAGE, 0);
    }
    console.error('batch submission unconfirmed', describe(e).message);
  } finally {
    inFlight(db).delete(key);
  }
  throw waiting();
}

/** Collects ended batches: records their cost and keeps the answers for their jobs. */
export async function pollBatches(db: Db): Promise<void> {
  const rows = db.prepare('SELECT * FROM ai_batch_requests WHERE error_type IS NULL AND text IS NULL ORDER BY created_at').all() as Row[];
  for (const row of rows) {
    if (!row.batch_id && inFlight(db).has(row.key)) continue;
    const expired = Date.now() - Date.parse(row.created_at) > LOST_MS;
    const { key } = readApiKey(db);
    if (!key) {
      if (expired) charge(db, row);
      continue;
    }
    const api = client(key, { maxRetries: 1, timeout: 60_000 });
    try {
      if (row.batch_id) await collect(db, api, row, row.batch_id);
      // Another key may belong to another workspace, whose list proves nothing.
      else if (expired || sha256(key) !== row.api_key_hash) charge(db, row);
      else await reconcile(db, api, row);
    } catch (e) {
      // Gone, or made with a key of another workspace.
      if (expired || (row.batch_id && e instanceof Anthropic.NotFoundError)) charge(db, row);
      else {
        console.error('batch poll failed', describe(e).message);
        // Shown under Settings, Failures, on the job that waits for this answer.
        db.prepare("UPDATE jobs SET last_error = ?, updated_at = ? WHERE id = ? AND status = 'queued'").run(
          `Batch check failed: ${describe(e).message}`,
          now(),
          row.job_id,
        );
      }
    }
  }
}

/**
 * A submission without a confirmed batch id (lost response, server error, dead process). The list
 * does not show custom ids, so ended batches nobody claims are searched by their results.
 */
async function reconcile(db: Db, api: Anthropic, row: Row): Promise<void> {
  if (Date.now() - Date.parse(row.created_at) < SETTLE_MS) return;
  const known = new Set((db.prepare('SELECT batch_id AS id FROM ai_batch_requests WHERE batch_id IS NOT NULL').all() as { id: string }[]).map((r) => r.id));
  let open = false;
  for await (const batch of api.messages.batches.list({ limit: 100 })) {
    if (Date.parse(batch.created_at) < Date.parse(row.created_at) - CLOCK_SKEW_MS) break;
    if (known.has(batch.id)) continue;
    if (batch.processing_status !== 'ended') {
      open = true;
      continue;
    }
    if (batch.archived_at) continue;
    for await (const line of await api.messages.batches.results(batch.id)) {
      if (line.custom_id !== row.key) continue;
      db.prepare('UPDATE ai_batch_requests SET batch_id = ? WHERE key = ?').run(batch.id, row.key);
      return collect(db, api, row, batch.id);
    }
  }
  // Every batch since then has been looked at: this one was never created, so it may be sent again.
  if (!open) drop(db, row.key);
}

async function collect(db: Db, api: Anthropic, row: Row, batchId: string): Promise<void> {
  const batch = await api.messages.batches.retrieve(batchId);
  const discarded = () => (db.prepare('SELECT discard FROM ai_batch_requests WHERE key = ?').get(row.key) as { discard: number } | undefined)?.discard === 1;
  if (batch.processing_status !== 'ended') {
    if (batch.processing_status === 'in_progress' && discarded()) await api.messages.batches.cancel(batchId);
    return;
  }
  let found: Anthropic.Messages.MessageBatchResult | undefined;
  for await (const line of await api.messages.batches.results(batchId)) if (line.custom_id === row.key) found = line.result;
  db.transaction(() => {
    const current = db.prepare('SELECT * FROM ai_batch_requests WHERE key = ? AND batch_id = ? AND error_type IS NULL').get(row.key, batchId) as
      | Row
      | undefined;
    if (!current) return;
    if (found?.type === 'succeeded') {
      const { message } = found;
      const usage = usageOf(message.usage);
      recordUsage(db, current, usage, costMicros(priceFor(db, current.model), usage, BATCH_FACTOR), { batch: true });
      // Not the cache: only the job can tell whether the answer is usable.
      if (current.discard) drop(db, current.key);
      else {
        db.prepare('UPDATE ai_batch_requests SET text = ?, stop_reason = ?, refusal_category = ? WHERE key = ?').run(
          textOf(message),
          message.stop_reason,
          message.stop_details?.category ?? null,
          current.key,
        );
      }
    } else if (current.discard) drop(db, current.key);
    else {
      const type = found?.type === 'errored' ? found.error.error.type : (found?.type ?? 'missing result');
      db.prepare('UPDATE ai_batch_requests SET error_type = ? WHERE key = ?').run(type, current.key);
    }
  })();
  // The prompt and answer need not stay at the provider.
  await api.messages.batches.delete(batchId).catch(logFailed('delete', batchId));
}

/** Before all data is wiped, key and batch ids included: best-effort cancellation. */
export function cancelBatches(db: Db): void {
  const { key } = readApiKey(db);
  const ids = db.prepare('SELECT batch_id AS id FROM ai_batch_requests WHERE batch_id IS NOT NULL AND error_type IS NULL AND text IS NULL').all() as {
    id: string;
  }[];
  purgeAiCache(db);
  if (!key) return;
  const api = client(key, { maxRetries: 1, timeout: 10_000 });
  for (const { id } of ids) api.messages.batches.cancel(id).catch(logFailed('cancel', id));
}
