import type { Db } from './db.js';

export type SearchKind = 'session' | 'message' | 'item' | 'prompt' | 'snippet';

/** Adds a document that is not indexed yet. */
export function insertDoc(db: Db, kind: SearchKind, refId: string, title: string, body: string): void {
  const { lastInsertRowid } = db.prepare('INSERT INTO search_fts (kind, ref_id, title, body) VALUES (?,?,?,?)').run(kind, refId, title, body);
  db.prepare('INSERT INTO search_rows (kind, ref_id, fts_rowid) VALUES (?,?,?)').run(kind, refId, lastInsertRowid);
}

export function indexDoc(db: Db, kind: SearchKind, refId: string, title: string, body: string): void {
  removeDoc(db, kind, refId);
  insertDoc(db, kind, refId, title, body);
}

export function removeDocs(db: Db, kind: SearchKind, refIds: string[]): void {
  if (refIds.length === 0) return;
  const match = 'kind = ? AND ref_id IN (SELECT value FROM json_each(?))';
  const args = [kind, JSON.stringify(refIds)] as const;
  db.prepare(`DELETE FROM search_fts WHERE rowid IN (SELECT fts_rowid FROM search_rows WHERE ${match})`).run(...args);
  db.prepare(`DELETE FROM search_rows WHERE ${match}`).run(...args);
}

export function removeDoc(db: Db, kind: SearchKind, refId: string): void {
  removeDocs(db, kind, [refId]);
}

/** Turns free text into a safe FTS5 query: every word quoted, last one a prefix. */
export function ftsQuery(text: string): string | null {
  // FTS5 reads a NUL as the end of the string.
  const words = text
    .replaceAll('\0', ' ')
    .split(/\s+/)
    .map((w) => w.replaceAll('"', ''))
    .filter(Boolean)
    .slice(0, 12);
  if (words.length === 0) return null;
  return words.map((w, i) => (i === words.length - 1 ? `"${w}"*` : `"${w}"`)).join(' ');
}
