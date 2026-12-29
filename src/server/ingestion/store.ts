import type { Published, PublishedValue } from '../../shared/publish.js';
import { purgeAiCache } from '../anthropic/cache.js';
import { type Db, now } from '../db.js';
import { indexDoc } from '../search.js';

export function sessionTags(db: Db, sessionId: string): string[] {
  return (db.prepare('SELECT tag FROM session_tags WHERE session_id = ? ORDER BY tag').all(sessionId) as { tag: string }[]).map((r) => r.tag);
}

export function publishedFields(db: Db, sessionId: string): Published | null {
  const row = db.prepare('SELECT revision, fields_version, published_at, fields_json FROM session_published WHERE session_id = ?').get(sessionId) as
    | (Omit<Published, 'fields'> & { fields_json: string })
    | undefined;
  if (!row) return null;
  const { fields_json, ...rest } = row;
  return { ...rest, fields: JSON.parse(fields_json) as PublishedValue[] };
}

const addTags = (db: Db, sessionId: string, tags: string[], origin: 'source' | 'user') => {
  const insert = db.prepare('INSERT OR IGNORE INTO session_tags (session_id, tag, origin) VALUES (?, ?, ?)');
  for (const tag of tags) insert.run(sessionId, tag, origin);
};

/** The user's edit: the list becomes exactly `tags`; a tag that stays keeps its origin. */
export function setTags(db: Db, sessionId: string, tags: string[]): void {
  db.prepare('DELETE FROM session_tags WHERE session_id = ? AND tag NOT IN (SELECT value FROM json_each(?))').run(sessionId, JSON.stringify(tags));
  addTags(db, sessionId, tags, 'user');
}

/** A new revision from the source replaces the source's tags and leaves the user's. */
export function setSourceTags(db: Db, sessionId: string, tags: string[]): void {
  db.prepare("DELETE FROM session_tags WHERE session_id = ? AND origin = 'source'").run(sessionId);
  addTags(db, sessionId, tags, 'source');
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

const REMOVED = '- [removed: the source session was deleted]';

/** Executions that only quoted the session as retrieved context stay, without the quoted text. */
function redactRetrieved(db: Db, sessionId: string): void {
  const rows = db
    .prepare(
      'SELECT r.execution_id AS id, r.entry, e.session_id AS copy FROM execution_retrievals r JOIN executions e ON e.id = r.execution_id WHERE r.session_id = ?',
    )
    .all(sessionId) as { id: string; entry: string; copy: string | null }[];
  // The quoting sessions hold this text too.
  purgeAiCache(
    db,
    rows.flatMap((r) => (r.copy ? [r.copy] : [])),
  );
  for (const { id, entry, copy } of rows) {
    // The step log holds before and after texts and diffs of them, so it goes as a whole.
    db.prepare("UPDATE executions SET processed_input = replace(processed_input, ?, ?), transform_log_json = '[]' WHERE id = ?").run(entry, REMOVED, id);
    db.prepare('UPDATE execution_messages SET content = replace(content, ?, ?) WHERE execution_id = ?').run(entry, REMOVED, id);
    const messages = db.prepare('SELECT id, content FROM messages WHERE session_id = ? AND instr(content, ?) > 0').all(copy, entry) as {
      id: string;
      content: string;
    }[];
    removeMessageDocs(
      db,
      messages.map((m) => m.id),
    );
    for (const message of messages) {
      const content = message.content.replaceAll(entry, () => REMOVED);
      db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, message.id);
      db.prepare('DELETE FROM message_versions WHERE message_id = ?').run(message.id);
      db.prepare("INSERT INTO search_fts (kind, ref_id, title, body) VALUES ('message', ?, '', ?)").run(message.id, content);
    }
  }
  db.prepare('DELETE FROM execution_retrievals WHERE session_id = ?').run(sessionId);
}

/** Executions run on the session, or recorded as it, hold its text: they and their own sessions go too. */
function deleteExecutionsOf(db: Db, sessionId: string): void {
  const rows = db.prepare('SELECT id, session_id FROM executions WHERE session_id = ? OR source_session_id = ?').all(sessionId, sessionId) as {
    id: string;
    session_id: string | null;
  }[];
  for (const row of rows) {
    // Deleted before recursing, so no execution is visited twice.
    if (!db.prepare('DELETE FROM executions WHERE id = ?').run(row.id).changes) continue;
    if (row.session_id && row.session_id !== sessionId) deleteSession(db, row.session_id);
  }
}

export function deleteSession(db: Db, sessionId: string): void {
  // Cached model answers are derived text too.
  purgeAiCache(db, [sessionId]);
  redactRetrieved(db, sessionId);
  deleteExecutionsOf(db, sessionId);
  const messageIds = (db.prepare('SELECT id FROM messages WHERE session_id = ?').all(sessionId) as { id: string }[]).map((r) => r.id);
  detachSources(db, messageIds, sessionId);
  removeMessageDocs(db, messageIds);
  db.prepare("DELETE FROM search_fts WHERE kind = 'session' AND ref_id = ?").run(sessionId);
  db.prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE status = 'queued' AND json_extract(payload_json, '$.sessionId') = ?").run(
    now(),
    sessionId,
  );
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}
