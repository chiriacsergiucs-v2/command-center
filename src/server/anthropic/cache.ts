/** The result cache for AiProvider calls. Cached answers are derived text (R-12.9). */
import { type Db, now, sha256 } from '../db.js';

const KEEP_MS = 30 * 24 * 3600 * 1000;

export interface Answer {
  text: string;
  stopReason: string | null;
  refusalCategory: string | null;
}
/** The sessions an input was built from; undefined when that is not known. */
export type Sources = string[] | undefined;

/** Everything that shapes the answer. The random data delimiter is deliberately not part of it. */
export const cacheKey = (model: string, instructions: string, data: string, schema: object | undefined, effort: string): string =>
  sha256(JSON.stringify([model, instructions, data, schema ?? null, effort]));

export const toJson = (sources: Sources): string | null => (sources ? JSON.stringify(sources) : null);
/** One row can serve several inputs: it derives from all of their sessions. */
export const merge = (stored: string | null, more: Sources): string | null =>
  stored === null || !more ? null : JSON.stringify([...new Set([...(JSON.parse(stored) as string[]), ...more])]);

interface Deletions {
  count: number;
  all: number;
  sessions: Map<string, number>;
}
const deletions = new WeakMap<Db, Deletions>();
const deleted = (db: Db): Deletions => {
  let d = deletions.get(db);
  if (!d) {
    d = { count: 0, all: 0, sessions: new Map() };
    deletions.set(db, d);
  }
  return d;
};
/** Taken when data is read, to tell later whether any of it was deleted meanwhile. */
export const cacheEpoch = (db: Db): number => deleted(db).count;
export function deletedSince(db: Db, epoch: number, sources: Sources): boolean {
  const d = deleted(db);
  if (!sources) return d.count > epoch;
  return d.all > epoch || sources.some((id) => (d.sessions.get(id) ?? 0) > epoch);
}

/** `newerThan`: an explicit reprocess or retry only accepts answers produced after it was asked for. */
export function readCache(db: Db, key: string, newerThan = ''): (Answer & { sources: string | null }) | null {
  const row = db.prepare('SELECT text, sources_json AS sources FROM ai_cache WHERE key = ? AND created_at > ?').get(key, newerThan) as
    | { text: string; sources: string | null }
    | undefined;
  return row ? { ...row, stopReason: 'end_turn', refusalCategory: null } : null;
}

export function writeCache(db: Db, key: string, text: string, sources: string | null): void {
  const old = new Date(Date.now() - KEEP_MS).toISOString();
  db.prepare('DELETE FROM ai_cache WHERE created_at < ?').run(old);
  db.prepare('DELETE FROM ai_batch_requests WHERE text IS NOT NULL AND created_at < ?').run(old);
  db.prepare('INSERT OR REPLACE INTO ai_cache (key, text, sources_json, created_at) VALUES (?,?,?,?)').run(key, text, sources, now());
}

export function addCacheSources(db: Db, key: string, stored: string | null, more: Sources): void {
  db.prepare('UPDATE ai_cache SET sources_json = ? WHERE key = ?').run(merge(stored, more), key);
}

/**
 * Removes every answer that can derive from deleted text: those built from one of the sessions and
 * those of unknown origin. Without `sessionIds`, everything. Batches still running are marked:
 * their cost is recorded, their answers are not kept.
 */
export function purgeAiCache(db: Db, sessionIds?: string[]): void {
  const d = deleted(db);
  d.count++;
  if (sessionIds) for (const id of sessionIds) d.sessions.set(id, d.count);
  else d.all = d.count;
  const hit = sessionIds ? '(sources_json IS NULL OR EXISTS (SELECT 1 FROM json_each(sources_json) WHERE value IN (SELECT value FROM json_each(@ids))))' : '1';
  const params = sessionIds ? { ids: JSON.stringify(sessionIds) } : {};
  for (const sql of [
    `DELETE FROM ai_cache WHERE ${hit}`,
    `DELETE FROM ai_rejected WHERE ${hit}`,
    `DELETE FROM ai_batch_requests WHERE (error_type IS NOT NULL OR text IS NOT NULL) AND ${hit}`,
    `UPDATE ai_batch_requests SET discard = 1 WHERE ${hit}`,
  ]) {
    db.prepare(sql).run(params);
  }
}
