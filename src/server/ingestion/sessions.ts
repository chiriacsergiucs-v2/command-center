import { Hono } from 'hono';
import { z } from 'zod';
import { tagsSchema } from '../../shared/session-export.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, now, truncateWal } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { ftsQuery } from '../search.js';
import { deleteSession, indexSession, publishedFields, sessionTags, setTags } from './store.js';

const day = z.union([z.iso.date(), z.iso.datetime()]);
const listQuery = z.object({
  q: z.string().max(500).optional(),
  source: z.string().max(100).optional(),
  project: z.string().max(200).optional(),
  repo: z.string().max(200).optional(),
  workspace: z.string().max(200).optional(),
  tag: z.string().max(60).optional(),
  status: z.enum(['active', 'archived']).optional(),
  from: day.optional(),
  to: day.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
});

const ids = z.array(z.string().max(100)).min(1).max(100);

const SELECT = `SELECT s.id, s.external_id, src.slug AS source, s.title, s.status, p.name AS project, r.name AS repo, w.name AS workspace,
    s.model, s.client_version, s.started_at, s.ended_at, s.current_revision AS revision, s.created_at, s.updated_at,
    (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count`;
const FROM = `FROM sessions s
  JOIN sources src ON src.id = s.source_id
  LEFT JOIN projects p ON p.id = s.project_id
  LEFT JOIN projects r ON r.id = s.repo_id
  LEFT JOIN projects w ON w.id = s.workspace_id`;

export function sessionRoutes(db: Db) {
  const app = new Hono<AuthEnv>();

  const find = (id: string) => {
    const row = db.prepare(`${SELECT} ${FROM} WHERE s.id = ? AND s.deleted_at IS NULL`).get(id) as { id: string } | undefined;
    if (!row) throw notFound('Session');
    return row;
  };

  app.get('/', (c) => {
    const query = listQuery.parse(c.req.query());
    const where = ['s.deleted_at IS NULL'];
    const args: string[] = [];
    const add = (sql: string, ...values: string[]) => {
      where.push(sql);
      args.push(...values);
    };
    const match = query.q ? ftsQuery(query.q) : null;
    if (match) {
      add(
        `(s.id IN (SELECT ref_id FROM search_fts WHERE search_fts MATCH ? AND kind = 'session')
          OR s.id IN (SELECT session_id FROM messages WHERE id IN (SELECT ref_id FROM search_fts WHERE search_fts MATCH ? AND kind = 'message')))`,
        match,
        match,
      );
    }
    if (query.source) add('src.slug = ?', query.source);
    if (query.project) add('p.name = ?', query.project);
    if (query.repo) add('r.name = ?', query.repo);
    if (query.workspace) add('w.name = ?', query.workspace);
    if (query.tag) add('EXISTS (SELECT 1 FROM session_tags t WHERE t.session_id = s.id AND t.tag = ?)', query.tag);
    if (query.status) add('s.status = ?', query.status);
    if (query.from) add('s.started_at >= ?', new Date(query.from).toISOString());
    // A date-only upper bound includes that whole day.
    if (query.to) add('s.started_at <= ?', new Date(query.to.length === 10 ? `${query.to}T23:59:59.999Z` : query.to).toISOString());

    const condition = `WHERE ${where.join(' AND ')}`;
    const total = (db.prepare(`SELECT COUNT(*) AS n ${FROM} ${condition}`).get(...args) as { n: number }).n;
    const rows = db
      .prepare(`${SELECT} ${FROM} ${condition} ORDER BY s.started_at DESC, s.id DESC LIMIT ? OFFSET ?`)
      .all(...args, query.page_size, (query.page - 1) * query.page_size) as { id: string }[];
    return c.json({
      sessions: rows.map((row) => ({ ...row, tags: sessionTags(db, row.id) })),
      total,
      page: query.page,
      page_size: query.page_size,
    });
  });

  /** Values for the list's filter chips. */
  app.get('/filters', (c) => {
    const names = (sql: string) => (db.prepare(sql).all() as { name: string }[]).map((r) => r.name);
    return c.json({
      sources: names('SELECT slug AS name FROM sources ORDER BY slug'),
      projects: names("SELECT name FROM projects WHERE kind = 'project' ORDER BY name"),
      repos: names("SELECT name FROM projects WHERE kind = 'repo' ORDER BY name"),
      workspaces: names("SELECT name FROM projects WHERE kind = 'workspace' ORDER BY name"),
      tags: names('SELECT DISTINCT tag AS name FROM session_tags ORDER BY tag'),
    });
  });

  const existing = (list: string[]) =>
    (
      db.prepare('SELECT id FROM sessions WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))').all(JSON.stringify(list)) as { id: string }[]
    ).map((r) => r.id);

  /** Adds tags to every selected session; all or nothing. */
  app.post('/bulk-tags', async (c) => {
    const body = z.object({ ids, tags: tagsSchema.min(1) }).parse(await c.req.json());
    const updated = db.transaction(() => {
      const found = existing(body.ids);
      for (const id of found) {
        const tags = [...new Set([...sessionTags(db, id), ...body.tags])];
        if (!tagsSchema.safeParse(tags).success) throw new AppError(422, 'A session would have more than 50 tags');
        setTags(db, id, tags);
        db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now(), id);
        indexSession(db, id);
        audit(db, c.get('userId'), 'session.tags_update', 'session', id);
      }
      return found.length;
    })();
    return c.json({ updated });
  });

  app.post('/bulk-delete', async (c) => {
    const body = z.object({ ids }).parse(await c.req.json());
    const deleted = db.transaction(() => {
      const found = existing(body.ids);
      for (const id of found) {
        deleteSession(db, id);
        audit(db, c.get('userId'), 'session.delete', 'session', id);
      }
      return found.length;
    })();
    truncateWal(db);
    return c.json({ deleted });
  });

  /** Pushes that did not become a revision, so a failing sender can be diagnosed. */
  app.get('/ingest-events', (c) => {
    const events = db
      .prepare(
        `SELECT e.id, e.at, e.outcome, t.label AS token, src.slug AS source, s.id AS session_id, s.title AS session_title,
           COALESCE(json_extract(e.response_json, '$.body.error'), json_extract(e.response_json, '$.error')) AS error
         FROM ingest_events e
         LEFT JOIN api_tokens t ON t.id = e.token_id
         LEFT JOIN sources src ON src.id = t.source_id
         LEFT JOIN sessions s ON s.id = e.session_id
         WHERE e.outcome IN ('rejected','conflict') ORDER BY e.at DESC, e.id DESC LIMIT 100`,
      )
      .all();
    return c.json({ events });
  });

  app.get('/:id/messages/:messageId/versions', (c) => {
    const { id } = find(c.req.param('id'));
    const message = db.prepare('SELECT id FROM messages WHERE id = ? AND session_id = ?').get(c.req.param('messageId'), id) as { id: string } | undefined;
    if (!message) throw notFound('Message');
    return c.json({ versions: db.prepare('SELECT revision, content FROM message_versions WHERE message_id = ? ORDER BY revision DESC').all(message.id) });
  });

  app.get('/:id', (c) => {
    const session = find(c.req.param('id'));
    return c.json({
      session: { ...session, tags: sessionTags(db, session.id) },
      published: publishedFields(db, session.id),
      messages: db
        .prepare(
          `SELECT m.id, m.idx AS "index", m.role, m.content, m.created_at, m.model, r.revision,
             (SELECT COUNT(*) FROM message_versions v WHERE v.message_id = m.id) AS earlier_versions
           FROM messages m JOIN session_revisions r ON r.id = m.revision_id WHERE m.session_id = ? ORDER BY m.idx`,
        )
        .all(session.id),
      revisions: db
        .prepare('SELECT revision, mode, message_count, content_hash, ingested_at FROM session_revisions WHERE session_id = ? ORDER BY revision DESC')
        .all(session.id),
      items: db
        .prepare(
          `SELECT DISTINCT i.id, i.title, i.reviewed, c.slug AS collection_slug, c.name AS collection_name
           FROM item_sources so JOIN items i ON i.id = so.item_id JOIN collections c ON c.id = i.collection_id
           WHERE so.session_id = ? AND i.merged_into_id IS NULL ORDER BY c.name, i.title, i.id`,
        )
        .all(session.id),
      rule_runs: db
        .prepare(
          `SELECT rr.id, rr.rule_id, ru.name AS rule_name, rr.rule_version, rr.session_revision, rr.run_no, rr.status,
             rr.error, rr.started_at, rr.finished_at
           FROM rule_runs rr JOIN rules ru ON ru.id = rr.rule_id WHERE rr.session_id = ? ORDER BY rr.id DESC`,
        )
        .all(session.id),
    });
  });

  app.put('/:id/tags', async (c) => {
    const { tags } = z.object({ tags: tagsSchema }).parse(await c.req.json());
    const { id } = find(c.req.param('id'));
    db.transaction(() => {
      setTags(db, id, tags);
      db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now(), id);
      indexSession(db, id);
      audit(db, c.get('userId'), 'session.tags_update', 'session', id);
    })();
    return c.json({ tags: sessionTags(db, id) });
  });

  app.delete('/:id', (c) => {
    const { id } = find(c.req.param('id'));
    db.transaction(() => {
      deleteSession(db, id);
      audit(db, c.get('userId'), 'session.delete', 'session', id);
    })();
    truncateWal(db);
    return c.json({ ok: true });
  });

  return app;
}
