import type { Db } from './db.js';

export type SearchKind = 'session' | 'message' | 'item' | 'prompt' | 'snippet';

export function indexDoc(db: Db, kind: SearchKind, refId: string, title: string, body: string): void {
  removeDoc(db, kind, refId);
  db.prepare('INSERT INTO search_fts (kind, ref_id, title, body) VALUES (?,?,?,?)').run(kind, refId, title, body);
}

export function removeDoc(db: Db, kind: SearchKind, refId: string): void {
  db.prepare('DELETE FROM search_fts WHERE kind = ? AND ref_id = ?').run(kind, refId);
}

/** Turns free text into a safe FTS5 query: every word quoted, last one a prefix. */
export function ftsQuery(text: string): string | null {
  const words = text
    .split(/\s+/)
    .map((w) => w.replaceAll('"', ''))
    .filter(Boolean)
    .slice(0, 12);
  if (words.length === 0) return null;
  return words.map((w, i) => (i === words.length - 1 ? `"${w}"*` : `"${w}"`)).join(' ');
}
