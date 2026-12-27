import type { Db } from '../db.js';
import { ftsQuery } from '../search.js';

const STALE_DAYS = 90;
const FEW_ITEMS = 3;

export interface Source {
  sessionId: string | null;
  title: string;
  href: string | null;
  excerpt: string | null;
  deleted: boolean;
}

export interface Claim {
  id: string;
  entityId: string | null;
  entity: string | null;
  predicate: string;
  value: string;
  observedAt: string;
  sources: Source[];
}

interface SourceRow {
  sessionId: string | null;
  title: string | null;
  excerpt: string | null;
  deleted: number;
}

function toSource(r: SourceRow): Source {
  return {
    sessionId: r.sessionId,
    title: r.sessionId ? (r.title ?? 'Untitled session') : 'Source deleted',
    href: r.sessionId ? `/sessions/${r.sessionId}` : null,
    excerpt: r.excerpt,
    deleted: r.deleted === 1 || !r.sessionId,
  };
}

const SESSION_JOIN = 'LEFT JOIN sessions s ON s.id = x.session_id AND s.deleted_at IS NULL';
const SESSION_TITLE = 's.id AS sessionId, COALESCE(s.title, s.external_id) AS title';

export function claimSources(db: Db, claimId: string): Source[] {
  return (
    db
      .prepare(`SELECT ${SESSION_TITLE}, x.excerpt, x.source_deleted AS deleted FROM claim_sources x ${SESSION_JOIN} WHERE x.claim_id = ? LIMIT 10`)
      .all(claimId) as SourceRow[]
  ).map(toSource);
}

interface ClaimRow {
  id: string;
  entityId: string | null;
  entity: string | null;
  predicate: string;
  value: string;
  observedAt: string;
}
const CLAIM = `SELECT c.id, c.subject_entity_id AS entityId, e.canonical_name AS entity, c.predicate, c.value_text AS value, c.observed_at AS observedAt
  FROM claims c LEFT JOIN entities e ON e.id = c.subject_entity_id`;
const toClaim = (db: Db, r: ClaimRow): Claim => ({ ...r, sources: claimSources(db, r.id) });

export function claimById(db: Db, id: string): Claim | null {
  const row = db.prepare(`${CLAIM} WHERE c.id = ?`).get(id) as ClaimRow | undefined;
  return row ? toClaim(db, row) : null;
}

export function claimsForEntity(db: Db, entityId: string, limit = 100): Claim[] {
  return (db.prepare(`${CLAIM} WHERE c.subject_entity_id = ? ORDER BY c.observed_at DESC LIMIT ?`).all(entityId, limit) as ClaimRow[]).map((r) =>
    toClaim(db, r),
  );
}

// ---------- entities ----------

export interface Entity {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  sessions: number;
  claims: number;
}

export function entities(db: Db): Entity[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.kind, e.canonical_name AS name,
       (SELECT json_group_array(a.alias) FROM entity_aliases a WHERE a.entity_id = e.id) AS aliases,
       (SELECT COUNT(DISTINCT cs.session_id) FROM claims c JOIN claim_sources cs ON cs.claim_id = c.id WHERE c.subject_entity_id = e.id) AS sessions,
       (SELECT COUNT(*) FROM claims c WHERE c.subject_entity_id = e.id) AS claims
     FROM entities e WHERE e.merged_into_id IS NULL ORDER BY sessions DESC, name LIMIT 1000`,
    )
    .all() as (Omit<Entity, 'aliases'> & { aliases: string })[];
  return rows.map((r) => ({ ...r, aliases: JSON.parse(r.aliases) as string[] }));
}

const squash = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
const bigrams = (s: string) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));

export function mergeSuggestions(list: Entity[]) {
  const prepared = list.slice(0, 500).map((e) => {
    const names = [e.name, ...e.aliases].map(squash).filter(Boolean);
    return { e, names, grams: bigrams(names[0] ?? '') };
  });
  const found: { winner: { id: string; name: string; kind: string }; loser: { id: string; name: string; kind: string }; reason: string }[] = [];
  for (let i = 0; i < prepared.length && found.length < 30; i++) {
    for (let j = i + 1; j < prepared.length && found.length < 30; j++) {
      const a = prepared[i]!;
      const b = prepared[j]!;
      let reason = a.names.some((n) => b.names.includes(n)) ? 'same name or alias' : '';
      // Numbers distinguish product models, so differing digits are never suggested.
      if (!reason && a.grams.size > 2 && b.grams.size > 2 && a.names[0]!.replace(/\D/g, '') === b.names[0]!.replace(/\D/g, '')) {
        let shared = 0;
        for (const g of a.grams) if (b.grams.has(g)) shared++;
        if ((2 * shared) / (a.grams.size + b.grams.size) >= 0.8) reason = 'similar spelling';
      }
      if (!reason) continue;
      // The list is ordered by use, so the earlier entry survives.
      found.push({ winner: { id: a.e.id, name: a.e.name, kind: a.e.kind }, loser: { id: b.e.id, name: b.e.name, kind: b.e.kind }, reason });
    }
  }
  return found;
}

// ---------- trends ----------

export type Bucket = 'day' | 'week' | 'month';
export type TrendOf = 'entities' | 'topics';

export function trends(db: Db, bucket: Bucket, of: TrendOf) {
  // Week buckets are labelled by their Monday.
  const period = (column: string) =>
    bucket === 'day' ? `substr(${column},1,10)` : bucket === 'month' ? `substr(${column},1,7)` : `date(${column}, '-6 days', 'weekday 1')`;
  const rows = db
    .prepare(
      of === 'entities'
        ? `SELECT e.id, e.canonical_name AS label, ${period('s.started_at')} AS period, COUNT(DISTINCT s.id) AS n
         FROM claims c JOIN entities e ON e.id = c.subject_entity_id JOIN claim_sources cs ON cs.claim_id = c.id
         JOIN sessions s ON s.id = cs.session_id AND s.deleted_at IS NULL GROUP BY e.id, period`
        : `SELECT lower(t.name) AS id, t.name AS label, ${period('s.started_at')} AS period, COUNT(DISTINCT s.id) AS n
         FROM (SELECT session_id, tag AS name FROM session_tags
               UNION SELECT session_id, body AS name FROM knowledge_records WHERE kind = 'category' AND status <> 'dismissed') t
         JOIN sessions s ON s.id = t.session_id AND s.deleted_at IS NULL GROUP BY lower(t.name), period`,
    )
    .all() as { id: string; label: string; period: string; n: number }[];
  const periods = [...new Set(rows.map((r) => r.period))].sort().slice(-12);
  const series = new Map<string, { id: string; label: string; counts: number[]; total: number }>();
  for (const r of rows) {
    const at = periods.indexOf(r.period);
    if (at < 0) continue;
    const entry = series.get(r.id) ?? { id: r.id, label: r.label, counts: periods.map(() => 0), total: 0 };
    entry.counts[at] = r.n;
    entry.total += r.n;
    series.set(r.id, entry);
  }
  return {
    periods,
    series: [...series.values()]
      .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
      .slice(0, 15)
      .map((s) => ({ ...s, href: of === 'entities' ? `/insights?tab=entities&entity=${s.id}` : '/sessions' })),
  };
}

// ---------- contradictions ----------

/** Claims on the same subject and predicate with different values from different sessions (R-11.3). */
export function contradictions(db: Db, limit = 100) {
  const pairs = db
    .prepare(
      `SELECT DISTINCT a.id AS a, b.id AS b, b.observed_at AS at FROM claims a
     JOIN claims b ON b.subject_entity_id = a.subject_entity_id AND lower(b.predicate) = lower(a.predicate) AND a.id < b.id
     JOIN claim_sources sa ON sa.claim_id = a.id AND sa.session_id IS NOT NULL
     JOIN claim_sources sb ON sb.claim_id = b.id AND sb.session_id IS NOT NULL AND sb.session_id <> sa.session_id
     WHERE lower(a.predicate) <> 'mentioned' AND a.status <> 'superseded' AND b.status <> 'superseded'
       AND CASE WHEN a.value_num IS NOT NULL AND b.value_num IS NOT NULL THEN a.value_num <> b.value_num
           ELSE lower(trim(a.value_text)) <> lower(trim(b.value_text)) END
     ORDER BY at DESC LIMIT ?`,
    )
    .all(limit) as { a: string; b: string }[];
  return pairs.map((p) => ({ id: `${p.a}:${p.b}`, a: claimById(db, p.a)!, b: claimById(db, p.b)! }));
}

/** Collection values that a later session changed. */
export function changedValues(db: Db) {
  const rows = db
    .prepare(
      `SELECT x.id, i.id AS itemId, i.title AS item, c.slug, x.field_key AS field, x.excerpt, x.source_deleted AS deleted, ${SESSION_TITLE}
     FROM item_sources x JOIN items i ON i.id = x.item_id AND i.merged_into_id IS NULL JOIN collections c ON c.id = i.collection_id ${SESSION_JOIN}
     WHERE x.role = 'contradiction' ORDER BY x.created_at DESC LIMIT 100`,
    )
    .all() as (SourceRow & { id: string; itemId: string; item: string; slug: string; field: string | null })[];
  return rows.map((r) => ({ id: r.id, item: r.item, field: r.field, href: `/collections/${r.slug}?item=${r.itemId}`, source: toSource(r) }));
}

// ---------- repeated topics and related sessions ----------

const STOP = new Set([
  'about',
  'after',
  'also',
  'and',
  'are',
  'best',
  'can',
  'could',
  'does',
  'for',
  'from',
  'have',
  'help',
  'how',
  'into',
  'need',
  'our',
  'should',
  'some',
  'that',
  'the',
  'their',
  'there',
  'this',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'care',
  'este',
  'pentru',
  'din',
  'cum',
]);

export const keywords = (text: string): string[] =>
  [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 2 && !STOP.has(w)),
    ),
  ].slice(0, 12);

export function repeated(db: Db) {
  const rows = db
    .prepare(
      `SELECT DISTINCT t.label, t.type, s.id AS sessionId, COALESCE(s.title, s.external_id) AS title FROM (
       SELECT e.canonical_name AS label, 'entity' AS type, cs.session_id AS sid
         FROM claims c JOIN entities e ON e.id = c.subject_entity_id JOIN claim_sources cs ON cs.claim_id = c.id
       UNION SELECT tag, 'tag', session_id FROM session_tags
       UNION SELECT body, 'category', session_id FROM knowledge_records WHERE kind = 'category' AND status <> 'dismissed'
     ) t JOIN sessions s ON s.id = t.sid AND s.deleted_at IS NULL ORDER BY s.started_at DESC LIMIT 20000`,
    )
    .all() as { label: string; type: string; sessionId: string; title: string }[];
  const groups = new Map<string, { label: string; type: string; sessions: { id: string; title: string }[] }>();
  for (const r of rows) {
    const key = `${r.type}:${r.label.toLowerCase()}`;
    const group = groups.get(key) ?? { label: r.label, type: r.type, sessions: [] };
    group.sessions.push({ id: r.sessionId, title: r.title });
    groups.set(key, group);
  }
  const topics = [...groups.values()]
    .filter((g) => g.sessions.length > 1)
    .sort((a, b) => b.sessions.length - a.sessions.length)
    .slice(0, 50);

  // Related pairs: shared entities, tags or categories, plus title words found by full-text search.
  const titles = new Map<string, string>();
  const pairs = new Map<string, { a: string; b: string; reasons: Set<string> }>();
  const link = (a: string, b: string, reason: string) => {
    if (a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const pair = pairs.get(`${x}:${y}`) ?? { a: x, b: y, reasons: new Set<string>() };
    pair.reasons.add(reason);
    pairs.set(`${x}:${y}`, pair);
  };
  for (const g of groups.values()) {
    const members = g.sessions.slice(0, 30);
    for (const s of members) titles.set(s.id, s.title);
    for (const [i, s] of members.entries()) {
      for (const o of members.slice(i + 1)) link(s.id, o.id, `${g.type} ${g.label}`);
    }
  }
  const byWord = db.prepare(
    `SELECT s.id, COALESCE(s.title, s.external_id) AS title FROM sessions s WHERE s.deleted_at IS NULL AND s.id IN (
       SELECT ref_id FROM search_fts WHERE search_fts MATCH @q AND kind = 'session'
       UNION SELECT m.session_id FROM search_fts f JOIN messages m ON m.id = f.ref_id WHERE search_fts MATCH @q AND f.kind = 'message'
     ) LIMIT 50`,
  );
  const cache = new Map<string, { id: string; title: string }[]>();
  const recent = db.prepare('SELECT id, title FROM sessions WHERE deleted_at IS NULL AND title IS NOT NULL ORDER BY started_at DESC LIMIT 40').all() as {
    id: string;
    title: string;
  }[];
  for (const session of recent) {
    titles.set(session.id, session.title);
    const hits = new Map<string, string[]>();
    for (const word of keywords(session.title).slice(0, 6)) {
      let found = cache.get(word);
      if (!found) {
        found = byWord.all({ q: `"${word}"` }) as { id: string; title: string }[];
        cache.set(word, found);
      }
      for (const o of found) {
        titles.set(o.id, o.title);
        hits.set(o.id, [...(hits.get(o.id) ?? []), word]);
      }
    }
    for (const [other, words] of hits) if (words.length >= 2) link(session.id, other, `words: ${words.join(', ')}`);
  }
  const related = [...pairs.values()]
    .sort((x, y) => y.reasons.size - x.reasons.size)
    .slice(0, 30)
    .map((p) => ({
      id: `${p.a}:${p.b}`,
      sessions: [p.a, p.b].map((id) => ({ id, title: titles.get(id) ?? id })),
      reasons: [...p.reasons].slice(0, 5),
    }));
  return { topics, related };
}

// ---------- records ----------

export interface Record_ {
  id: string;
  kind: string;
  body: string;
  status: string;
  createdAt: string;
  source: Source;
}

export function records(db: Db, kinds: string[], status?: string, limit = 200): Record_[] {
  const rows = db
    .prepare(
      `SELECT x.id, x.kind, x.body, x.status, x.created_at AS createdAt, x.excerpt,
       COALESCE(json_extract(x.data_json, '$.source_deleted'), 0) AS deleted, ${SESSION_TITLE}
     FROM knowledge_records x ${SESSION_JOIN}
     WHERE x.kind IN (SELECT value FROM json_each(@kinds)) AND (@status IS NULL OR x.status = @status)
     ORDER BY x.created_at DESC, x.id DESC LIMIT @limit`,
    )
    .all({ kinds: JSON.stringify(kinds), status: status ?? null, limit }) as (SourceRow & {
    id: string;
    kind: string;
    body: string;
    status: string;
    createdAt: string;
  })[];
  return rows.map((r) => ({ id: r.id, kind: r.kind, body: r.body, status: r.status, createdAt: r.createdAt, source: toSource(r) }));
}

export const OPEN_KINDS = ['open_question', 'incomplete_requirement', 'follow_up'];

export function decisions(db: Db, status?: string) {
  const rows = db
    .prepare(
      `SELECT x.id, x.summary, x.status, x.created_at AS createdAt, ${SESSION_TITLE}, 0 AS deleted,
       (SELECT CASE WHEN instr(m.content, x.summary) > 0 THEN substr(m.content, max(1, instr(m.content, x.summary) - 80), length(x.summary) + 160)
               ELSE substr(m.content, 1, 240) END FROM messages m WHERE m.id = x.message_id) AS excerpt
     FROM decisions x ${SESSION_JOIN} WHERE (@status IS NULL OR x.status = @status) ORDER BY x.created_at DESC LIMIT 200`,
    )
    .all({ status: status ?? null }) as (SourceRow & { id: string; summary: string; status: string; createdAt: string })[];
  return rows.map((r) => ({ id: r.id, summary: r.summary, status: r.status, createdAt: r.createdAt, source: toSource(r) }));
}

// ---------- knowledge gaps ----------

export interface Gap {
  id: string;
  scope: 'collection' | 'item' | 'topic' | 'entity';
  title: string;
  description: string;
  href: string;
  stale: boolean;
}

export function gaps(db: Db): Gap[] {
  const cutoff = new Date(Date.now() - STALE_DAYS * 86_400_000).toISOString();
  const found: Gap[] = [];
  const collections = db
    .prepare(
      `SELECT c.id, c.slug, c.name, COUNT(i.id) AS n, MAX(i.updated_at) AS latest
     FROM collections c LEFT JOIN items i ON i.collection_id = c.id AND i.merged_into_id IS NULL GROUP BY c.id ORDER BY c.name`,
    )
    .all() as { id: string; slug: string; name: string; n: number; latest: string | null }[];
  for (const c of collections) {
    const base = { id: `c:${c.id}`, scope: 'collection' as const, title: c.name, href: `/collections/${c.slug}` };
    if (c.n < FEW_ITEMS) found.push({ ...base, description: `Only ${c.n} item(s).`, stale: false });
    else if (c.latest! < cutoff) found.push({ ...base, description: `Nothing updated for over ${STALE_DAYS} days.`, stale: true });
  }
  const research = db
    .prepare(
      `SELECT i.id, i.title, c.slug, j.value AS date FROM items i JOIN collections c ON c.id = i.collection_id
     JOIN collection_fields f ON f.collection_id = c.id AND f.type = 'date' AND f.key LIKE '%research%'
     JOIN json_each(i.data_json) j ON j.key = f.key
     WHERE i.merged_into_id IS NULL AND j.value < ? ORDER BY j.value LIMIT 100`,
    )
    .all(cutoff.slice(0, 10)) as { id: string; title: string; slug: string; date: string }[];
  for (const r of research) {
    found.push({
      id: `i:${r.id}`,
      scope: 'item',
      title: r.title,
      description: `Researched ${r.date}, more than ${STALE_DAYS} days ago.`,
      href: `/collections/${r.slug}?item=${r.id}`,
      stale: true,
    });
  }
  for (const e of entities(db)
    .filter((x) => x.kind === 'topic' && x.sessions < 2)
    .slice(0, 50)) {
    found.push({
      id: `e:${e.id}`,
      scope: 'entity',
      title: e.name,
      description: `Topic seen in ${e.sessions} session(s).`,
      href: `/insights?tab=entities&entity=${e.id}`,
      stale: false,
    });
  }
  const stored = db
    .prepare('SELECT id, scope_kind AS scope, scope_ref AS ref, description FROM knowledge_gaps WHERE resolved_at IS NULL ORDER BY detected_at DESC LIMIT 100')
    .all() as { id: string; scope: 'collection' | 'topic' | 'entity'; ref: string; description: string }[];
  for (const g of stored) {
    const collection =
      g.scope === 'collection'
        ? (db.prepare('SELECT slug, name FROM collections WHERE id = ?').get(g.ref) as { slug: string; name: string } | undefined)
        : undefined;
    found.push({
      id: g.id,
      scope: g.scope,
      title: collection?.name ?? g.ref,
      description: g.description,
      stale: false,
      href: collection ? `/collections/${collection.slug}` : g.scope === 'entity' ? `/insights?tab=entities&entity=${g.ref}` : '/insights?tab=gaps',
    });
  }
  return found;
}

// ---------- dashboard ----------

export function actionableInsights(db: Db) {
  return [
    ...contradictions(db, 20).map((c) => ({
      id: c.id,
      title: `${c.a.entity ?? 'Claim'} — ${c.a.predicate}: ${c.a.value} vs ${c.b.value}`,
      detail: 'Contradiction',
      href: '/insights?tab=contradictions',
    })),
    ...records(db, OPEN_KINDS, 'open', 20).map((r) => ({
      id: r.id,
      title: r.body,
      detail: 'Open question',
      href: r.source.href ?? '/insights?tab=unresolved',
    })),
    ...decisions(db, 'open')
      .slice(0, 20)
      .map((d) => ({ id: d.id, title: d.summary, detail: 'Open decision', href: d.source.href ?? '/insights?tab=decisions' })),
    ...gaps(db)
      .filter((g) => g.stale)
      .slice(0, 20)
      .map((g) => ({ id: g.id, title: g.title, detail: `Stale research: ${g.description}`, href: g.href })),
  ];
}

// ---------- retrieval for natural-language query ----------

export interface Hit {
  kind: string;
  refId: string;
  title: string;
  href: string;
  excerpt: string;
}

export function retrieve(db: Db, question: string): { claims: Claim[]; sources: Hit[] } {
  const words = keywords(question);
  if (words.length === 0 || !ftsQuery(words.join(' '))) return { claims: [], sources: [] };
  const match = words.map((w) => `"${w}"*`).join(' OR ');
  const rows = db
    .prepare(
      `SELECT kind, ref_id AS refId, title, snippet(search_fts, 3, '', '', '…', 40) AS excerpt, substr(body, 1, 300) AS start
     FROM search_fts WHERE search_fts MATCH ? ORDER BY rank LIMIT 40`,
    )
    .all(match) as { kind: string; refId: string; title: string; excerpt: string; start: string }[];
  const sources = new Map<string, Hit>();
  for (const r of rows) {
    let href: string | null = null;
    let title = r.title;
    if (r.kind === 'message' || r.kind === 'session') {
      const s = db
        .prepare(
          `SELECT s.id, COALESCE(s.title, s.external_id) AS title FROM sessions s WHERE s.deleted_at IS NULL AND s.id =
           ${r.kind === 'message' ? '(SELECT session_id FROM messages WHERE id = ?)' : '?'}`,
        )
        .get(r.refId) as { id: string; title: string } | undefined;
      if (s) [href, title] = [`/sessions/${s.id}`, s.title];
    } else if (r.kind === 'item') {
      const i = db
        .prepare('SELECT c.slug FROM items i JOIN collections c ON c.id = i.collection_id WHERE i.id = ? AND i.merged_into_id IS NULL')
        .get(r.refId) as { slug: string } | undefined;
      if (i) href = `/collections/${i.slug}?item=${r.refId}`;
    } else if (r.kind === 'prompt') href = `/prompts/${r.refId}`;
    else if (r.kind === 'snippet') href = '/snippets';
    // A session matched by title is superseded by a message hit, which has a real excerpt.
    if (href && (!sources.has(href) || r.kind === 'message'))
      sources.set(href, { kind: r.kind, refId: r.refId, title: title || r.kind, href, excerpt: r.excerpt || r.start });
    if (sources.size >= 12) break;
  }
  const claimIds = db
    .prepare(
      `SELECT DISTINCT c.id FROM claims c LEFT JOIN entities e ON e.id = c.subject_entity_id LEFT JOIN entity_aliases a ON a.entity_id = e.id
     JOIN json_each(?) w ON instr(lower(COALESCE(e.canonical_name,'') || ' ' || COALESCE(a.alias,'') || ' ' || c.predicate || ' ' || c.value_text), w.value) > 0
     GROUP BY c.id ORDER BY COUNT(DISTINCT w.value) DESC, c.observed_at DESC LIMIT 40`,
    )
    .all(JSON.stringify(words)) as { id: string }[];
  return { claims: claimIds.map((c) => claimById(db, c.id)!), sources: [...sources.values()] };
}
