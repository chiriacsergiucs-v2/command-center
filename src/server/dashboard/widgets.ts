import { monthlyLimitUsd } from '../anthropic/store.js';
import type { Db } from '../db.js';

export const widgetKinds = [
  'collection_summary',
  'new_items',
  'recent_activity',
  'recent_sessions',
  'failures',
  'pending_reviews',
  'saved_prompts',
  'executions',
  'api_usage',
  'insights',
  'notifications',
] as const;
export type WidgetKind = (typeof widgetKinds)[number];

export interface WidgetConfig {
  rows?: number;
  collectionId?: string;
  status?: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'refused';
  favouritesOnly?: boolean;
}

/** Every entry carries the in-app link to its record (R-6.3). */
export interface Entry {
  id: string;
  title: string;
  href: string;
  detail?: string;
  at?: string | null;
  review?: { collectionId: string; itemId: string; version: number };
  retryJobId?: string;
  notificationId?: string;
}

export interface WidgetData {
  entries: Entry[];
  fullHref: string;
  empty: string;
  total?: number;
  meter?: { spentUsd: number; capUsd: number | null; inputTokens: number; outputTokens: number };
}

const itemHref = (slug: string, id: string) => `/collections/${slug}?item=${id}`;

interface ItemRow {
  id: string;
  title: string;
  version: number;
  at: string;
  cid: string;
  slug: string;
  collection: string;
}

function unreviewed(db: Db, config: WidgetConfig, order: 'i.created_at DESC' | 'i.updated_at ASC', rows: number): { rows: ItemRow[]; total: number } {
  const where = 'i.reviewed = 0 AND i.merged_into_id IS NULL AND (@cid IS NULL OR i.collection_id = @cid)';
  const params = { cid: config.collectionId ?? null, rows };
  return {
    rows: db
      .prepare(
        `SELECT i.id, i.title, i.version, i.${order.startsWith('i.created') ? 'created_at' : 'updated_at'} AS at, c.id AS cid, c.slug, c.name AS collection
       FROM items i JOIN collections c ON c.id = i.collection_id WHERE ${where} ORDER BY ${order} LIMIT @rows`,
      )
      .all(params) as ItemRow[],
    total: (db.prepare(`SELECT COUNT(*) AS n FROM items i WHERE ${where}`).get(params) as { n: number }).n,
  };
}

const itemEntry = (r: ItemRow, detail: string): Entry => ({
  id: r.id,
  title: r.title,
  href: itemHref(r.slug, r.id),
  detail,
  at: r.at,
  review: { collectionId: r.cid, itemId: r.id, version: r.version },
});

/** Audit rows point at many record types; a deleted record falls back to its list page. */
function auditHref(db: Db, type: string | null, id: string | null): string {
  const one = (sql: string) => (id ? (db.prepare(sql).get(id) as Record<string, string> | undefined) : undefined);
  switch (type) {
    case 'session':
      return one('SELECT id FROM sessions WHERE id = ? AND deleted_at IS NULL') ? `/sessions/${id}` : '/sessions';
    case 'collection': {
      const row = one('SELECT slug FROM collections WHERE id = ?');
      return row ? `/collections/${row.slug}` : '/collections';
    }
    case 'item': {
      const row = one('SELECT c.slug FROM items i JOIN collections c ON c.id = i.collection_id WHERE i.id = ?');
      return row ? itemHref(row.slug!, id!) : '/collections';
    }
    case 'prompt':
      return one('SELECT id FROM prompts WHERE id = ?') ? `/prompts/${id}` : '/prompts';
    case 'rule':
      return one('SELECT id FROM rules WHERE id = ?') ? `/rules/${id}` : '/rules';
    case 'snippet':
      return '/snippets';
    case 'pipeline':
      return one("SELECT id FROM pipelines WHERE id = ? AND stage = 'post'") ? '/postprocessing' : '/preprocessing';
    case 'entity':
      return '/insights?tab=entities';
    case 'decision':
      return '/insights?tab=decisions';
    case 'knowledge_record':
      return '/insights?tab=unresolved';
    default:
      return '/settings';
  }
}

export interface Actionable {
  id: string;
  title: string;
  href: string;
  detail: string;
}

export function widgetData(db: Db, userId: string, kind: WidgetKind, config: WidgetConfig, actionable: () => Actionable[]): WidgetData {
  const rows = Math.min(50, Math.max(1, config.rows ?? 5));
  switch (kind) {
    case 'collection_summary': {
      const list = db
        .prepare(
          `SELECT c.id, c.slug, c.name,
           (SELECT COUNT(*) FROM items i WHERE i.collection_id = c.id AND i.merged_into_id IS NULL) AS items,
           (SELECT COUNT(*) FROM items i WHERE i.collection_id = c.id AND i.merged_into_id IS NULL AND i.reviewed = 0) AS unreviewed
         FROM collections c WHERE (@cid IS NULL OR c.id = @cid) ORDER BY c.name`,
        )
        .all({ cid: config.collectionId ?? null }) as { id: string; slug: string; name: string; items: number; unreviewed: number }[];
      return {
        fullHref: '/collections',
        empty: 'No collections yet.',
        entries: list.map((c) => ({ id: c.id, title: c.name, href: `/collections/${c.slug}`, detail: `${c.items} items · ${c.unreviewed} unreviewed` })),
      };
    }
    case 'new_items': {
      const found = unreviewed(db, config, 'i.created_at DESC', rows);
      return { fullHref: '/collections', empty: 'Nothing new to review.', total: found.total, entries: found.rows.map((r) => itemEntry(r, r.collection)) };
    }
    case 'pending_reviews': {
      // The review queue: longest waiting first, saying whether it is new or changed since it was added.
      const found = unreviewed(db, config, 'i.updated_at ASC', rows);
      return {
        fullHref: '/collections',
        empty: 'The review queue is empty.',
        total: found.total,
        entries: found.rows.map((r) => itemEntry(r, `${r.collection} · ${r.version > 1 ? 'changed, waiting since' : 'new, waiting since'}`)),
      };
    }
    case 'recent_activity': {
      const audit = db
        .prepare(
          "SELECT id, at, action, entity_type AS type, entity_id AS entityId FROM audit_log WHERE action NOT LIKE 'auth.%' AND action NOT LIKE 'dashboard.%' ORDER BY at DESC, id DESC LIMIT ?",
        )
        .all(rows) as { id: string; at: string; action: string; type: string | null; entityId: string | null }[];
      const notes = db
        .prepare('SELECT id, title, body, target_ref AS target, created_at AS at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(userId, rows) as { id: string; title: string; body: string | null; target: string | null; at: string }[];
      const entries: Entry[] = [
        ...audit.map((a) => ({ id: a.id, title: a.action.replace(/[._]/g, ' '), href: auditHref(db, a.type, a.entityId), at: a.at })),
        ...notes.map((n) => {
          const [type = null, id = null] = n.target?.split(':') ?? [];
          return { id: n.id, title: n.title, detail: n.body ?? undefined, href: auditHref(db, type, id), at: n.at };
        }),
      ];
      return { fullHref: '/settings', empty: 'No activity yet.', entries: entries.sort((a, b) => b.at!.localeCompare(a.at!)).slice(0, rows) };
    }
    case 'notifications': {
      const list = db
        .prepare(
          'SELECT id, title, body, target_ref AS target, created_at AS at FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ?',
        )
        .all(userId, rows) as { id: string; title: string; body: string | null; target: string | null; at: string }[];
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId) as { n: number };
      return {
        fullHref: '/',
        empty: 'No unread notifications.',
        total: n,
        entries: list.map((note) => {
          const [type = null, id = null] = note.target?.split(':') ?? [];
          return { id: note.id, title: note.title, detail: note.body ?? undefined, href: auditHref(db, type, id), at: note.at, notificationId: note.id };
        }),
      };
    }
    case 'recent_sessions': {
      const list = db
        .prepare(
          `SELECT s.id, COALESCE(s.title, s.external_id) AS title, src.slug AS source, s.created_at AS at
         FROM sessions s JOIN sources src ON src.id = s.source_id WHERE s.deleted_at IS NULL ORDER BY s.created_at DESC, s.id DESC LIMIT ?`,
        )
        .all(rows) as { id: string; title: string; source: string; at: string }[];
      return {
        fullHref: '/sessions',
        empty: 'No sessions yet. Import one or create an ingestion token in Settings.',
        entries: list.map((s) => ({ id: s.id, title: s.title, href: `/sessions/${s.id}`, detail: s.source, at: s.at })),
      };
    }
    case 'failures': {
      const list = db
        .prepare(
          `SELECT j.id, j.type, j.status, j.last_error AS error, j.updated_at AS at, s.id AS sessionId
         FROM jobs j LEFT JOIN sessions s ON s.id = json_extract(j.payload_json, '$.sessionId') AND s.deleted_at IS NULL
         WHERE j.status IN ('failed','dead') ORDER BY j.updated_at DESC LIMIT ?`,
        )
        .all(rows) as { id: string; type: string; status: string; error: string | null; at: string; sessionId: string | null }[];
      return {
        fullHref: '/settings',
        empty: 'No failed jobs.',
        total: (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('failed','dead')").get() as { n: number }).n,
        entries: list.map((j) => ({
          id: j.id,
          title: `${j.type.replace(/_/g, ' ')} (${j.status})`,
          detail: j.error?.slice(0, 200),
          at: j.at,
          href: j.sessionId ? `/sessions/${j.sessionId}` : '/settings',
          retryJobId: j.id,
        })),
      };
    }
    case 'saved_prompts': {
      const list = db
        .prepare(
          `SELECT id, title, category, favourite, updated_at AS at FROM prompts WHERE (@all = 1 OR favourite = 1)
         ORDER BY favourite DESC, updated_at DESC LIMIT @rows`,
        )
        .all({ all: config.favouritesOnly ? 0 : 1, rows }) as { id: string; title: string; category: string | null; favourite: number; at: string }[];
      return {
        fullHref: '/prompts',
        empty: config.favouritesOnly ? 'No favourite prompts yet.' : 'No saved prompts yet.',
        entries: list.map((p) => ({
          id: p.id,
          title: `${p.favourite ? '★ ' : ''}${p.title}`,
          href: `/prompts/${p.id}`,
          detail: p.category ?? undefined,
          at: p.at,
        })),
      };
    }
    case 'executions': {
      const list = db
        .prepare(
          `SELECT e.id, e.model, e.status, e.started_at AS at, s.id AS sessionId, p.id AS promptId, p.title
         FROM executions e LEFT JOIN sessions s ON s.id = e.session_id AND s.deleted_at IS NULL LEFT JOIN prompts p ON p.id = e.prompt_id
         WHERE (@status IS NULL OR e.status = @status) ORDER BY e.started_at DESC LIMIT @rows`,
        )
        .all({ status: config.status ?? null, rows }) as {
        id: string;
        model: string;
        status: string;
        at: string;
        sessionId: string | null;
        promptId: string | null;
        title: string | null;
      }[];
      return {
        fullHref: '/execution',
        empty: 'No executions yet. Running prompts needs an API key.',
        entries: list.map((e) => ({
          id: e.id,
          title: e.title ?? 'Ad hoc execution',
          detail: `${e.status} · ${e.model}`,
          at: e.at,
          href: `/execution/${e.id}`,
        })),
      };
    }
    case 'api_usage': {
      const month = `${new Date().toISOString().slice(0, 7)}-01`;
      const sum = db
        .prepare(
          'SELECT COALESCE(SUM(cost_usd_micros),0) AS cost, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output FROM api_usage WHERE at >= ?',
        )
        .get(month) as { cost: number; input: number; output: number };
      const cap = monthlyLimitUsd(db);
      const list = db
        .prepare(
          `SELECT u.id, u.purpose, u.model, u.at, u.cost_usd_micros AS cost, u.cached, u.batch, s.id AS sessionId, e.prompt_id AS promptId
         FROM api_usage u LEFT JOIN executions e ON e.id = u.execution_id LEFT JOIN sessions s ON s.id = e.session_id AND s.deleted_at IS NULL
         ORDER BY u.at DESC LIMIT ?`,
        )
        .all(rows) as {
        id: string;
        purpose: string;
        model: string;
        at: string;
        cost: number;
        cached: number;
        batch: number;
        sessionId: string | null;
        promptId: string | null;
      }[];
      return {
        fullHref: '/settings',
        empty: 'No model calls recorded.',
        meter: { spentUsd: sum.cost / 1e6, capUsd: cap, inputTokens: sum.input, outputTokens: sum.output },
        entries: list.map((u) => ({
          id: u.id,
          title: `${u.purpose.replace(/_/g, ' ')} · ${u.model}`,
          detail: `$${(u.cost / 1e6).toFixed(4)}${u.cached ? ' (cached)' : u.batch ? ' (batch)' : ''}`,
          at: u.at,
          href: u.sessionId ? `/sessions/${u.sessionId}` : u.promptId ? `/prompts/${u.promptId}` : '/settings',
        })),
      };
    }
    case 'insights': {
      const all = actionable();
      return {
        fullHref: '/insights',
        empty: 'No contradictions, open questions, open decisions or stale research.',
        total: all.length,
        entries: all.slice(0, rows),
      };
    }
  }
}
