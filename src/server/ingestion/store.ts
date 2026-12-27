import { now, type Db } from '../db.js';
import { indexDoc } from '../search.js';

export function sessionTags(db: Db, sessionId: string): string[] {
  return (db.prepare('SELECT tag FROM session_tags WHERE session_id = ? ORDER BY tag').all(sessionId) as { tag: string }[]).map((r) => r.tag);
}

export function setTags(db: Db, sessionId: string, tags: string[]): void {
  db.prepare('DELETE FROM session_tags WHERE session_id = ?').run(sessionId);
  const insert = db.prepare('INSERT OR IGNORE INTO session_tags (session_id, tag) VALUES (?, ?)');
  for (const tag of tags) insert.run(sessionId, tag);
}

export function indexSession(db: Db, sessionId: string): void {
  const row = db
    .prepare(
      `SELECT s.title, s.external_id, p.name AS project, r.name AS repo, w.name AS workspace
       FROM sessions s
       LEFT JOIN projects p ON p.id = s.project_id
       LEFT JOIN projects r ON r.id = s.repo_id
       LEFT JOIN projects w ON w.id = s.workspace_id
       WHERE s.id = ?`,
    )
    .get(sessionId) as { title: string | null; external_id: string; project: string | null; repo: string | null; workspace: string | null };
  const body = [row.external_id, row.project, row.repo, row.workspace, ...sessionTags(db, sessionId)].filter(Boolean).join(' ');
  indexDoc(db, 'session', sessionId, row.title ?? '', body);
}

/** One scan for many messages: ref_id is unindexed in search_fts. */
export function removeMessageDocs(db: Db, messageIds: string[]): void {
  if (messageIds.length === 0) return;
  db.prepare("DELETE FROM search_fts WHERE kind = 'message' AND ref_id IN (SELECT value FROM json_each(?))").run(JSON.stringify(messageIds));
}

/** E26: rows citing removed messages (or a removed session) stay, but lose the excerpt. */
export function detachSources(db: Db, messageIds: string[], sessionId: string | null): void {
  const match = '(message_id IN (SELECT value FROM json_each(?)) OR session_id = ?)';
  const args = [JSON.stringify(messageIds), sessionId] as const;
  for (const table of ['item_sources', 'claim_sources']) {
    db.prepare(`UPDATE ${table} SET source_deleted = 1, excerpt = NULL, char_start = NULL, char_end = NULL WHERE ${match}`).run(...args);
  }
  db.prepare(
    `UPDATE knowledge_records SET excerpt = NULL, char_start = NULL, char_end = NULL,
       data_json = json_set(data_json, '$.source_deleted', json('true')) WHERE ${match}`,
  ).run(...args);
}

export function deleteSession(db: Db, sessionId: string): void {
  const messageIds = (db.prepare('SELECT id FROM messages WHERE session_id = ?').all(sessionId) as { id: string }[]).map((r) => r.id);
  detachSources(db, messageIds, sessionId);
  removeMessageDocs(db, messageIds);
  db.prepare("DELETE FROM search_fts WHERE kind = 'session' AND ref_id = ?").run(sessionId);
  db.prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE status = 'queued' AND json_extract(payload_json, '$.sessionId') = ?").run(now(), sessionId);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}
