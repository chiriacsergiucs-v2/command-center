import { z } from 'zod';
import type { Collection, CollectionInput, Field, FieldOptions, FieldType, Item, ItemQuery, Status } from '../../shared/collections.js';
import { type Db, newId, now } from '../db.js';
import { AppError, notFound } from '../errors.js';
import { indexDoc, removeDoc } from '../search.js';

type Data = Record<string, unknown>;

interface CollectionRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  extraction_instructions: string | null;
  is_template_seed: number;
  dedupe_key_fields: string;
  created_at: string;
  updated_at: string;
}
interface ItemRow {
  id: string;
  collection_id: string;
  status_id: string | null;
  title: string;
  data_json: string;
  dedupe_key: string | null;
  merged_into_id: string | null;
  reviewed: number;
  version: number;
  created_at: string;
  updated_at: string;
}

// ---------- definitions ----------

export function getCollection(db: Db, idOrSlug: string): Collection {
  const row = db.prepare('SELECT * FROM collections WHERE id = ? OR slug = ?').get(idOrSlug, idOrSlug) as CollectionRow | undefined;
  if (!row) throw notFound('Collection');
  const fields = db.prepare('SELECT * FROM collection_fields WHERE collection_id = ? ORDER BY position, key').all(row.id) as {
    id: string;
    key: string;
    label: string;
    type: FieldType;
    required: number;
    options_json: string | null;
    position: number;
  }[];
  const statuses = db.prepare('SELECT * FROM collection_statuses WHERE collection_id = ? ORDER BY position, key').all(row.id) as {
    id: string;
    key: string;
    label: string;
    position: number;
    is_terminal: number;
  }[];
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    extractionInstructions: row.extraction_instructions,
    isTemplateSeed: row.is_template_seed === 1,
    dedupeKeyFields: JSON.parse(row.dedupe_key_fields) as string[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    fields: fields.map(
      (f): Field => ({
        id: f.id,
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required === 1,
        options: f.options_json ? (JSON.parse(f.options_json) as FieldOptions) : null,
        position: f.position,
      }),
    ),
    statuses: statuses.map((s): Status => ({ id: s.id, key: s.key, label: s.label, position: s.position, isTerminal: s.is_terminal === 1 })),
  };
}

export function createCollection(db: Db, input: CollectionInput, isTemplateSeed = false): string {
  const id = newId();
  const at = now();
  db.transaction(() => {
    db.prepare(
      'INSERT INTO collections (id, slug, name, description, extraction_instructions, is_template_seed, dedupe_key_fields, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      input.slug,
      input.name,
      input.description ?? null,
      input.extractionInstructions ?? null,
      isTemplateSeed ? 1 : 0,
      JSON.stringify(input.dedupeKeyFields),
      at,
      at,
    );
    const field = db.prepare('INSERT INTO collection_fields (id, collection_id, key, label, type, required, options_json, position) VALUES (?,?,?,?,?,?,?,?)');
    for (const [i, f] of input.fields.entries()) {
      field.run(newId(), id, f.key, f.label, f.type, f.required ? 1 : 0, f.options ? JSON.stringify(f.options) : null, i);
    }
    const status = db.prepare('INSERT INTO collection_statuses (id, collection_id, key, label, position, is_terminal) VALUES (?,?,?,?,?,?)');
    for (const [i, s] of input.statuses.entries()) status.run(newId(), id, s.key, s.label, i, s.isTerminal ? 1 : 0);
  })();
  return id;
}

// ---------- validation ----------

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

function valueSchema(type: FieldType, options: FieldOptions | null | undefined): z.ZodType {
  const values = options?.values ?? [];
  switch (type) {
    case 'text':
    case 'entity':
      return z.string().trim().max(2000);
    case 'long_text':
      return z.string().max(50_000);
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'date':
      return z.string().refine((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)), 'Expected an ISO date');
    case 'url':
      return z.url({ protocol: /^https?$/ }).max(2000);
    case 'enum':
      return z.string().refine((v) => values.includes(v), `Expected one of: ${values.join(', ')}`);
    case 'multi_select':
      return z.array(z.string().refine((v) => values.includes(v), `Expected values from: ${values.join(', ')}`)).max(200);
    case 'reference':
      return z.string().max(60);
    case 'money':
      // No conversion: amount and currency are stored as given (E15); only a missing currency takes the field default.
      return z.object({
        amount: z.number().min(0),
        currency: z.preprocess(
          (v) => (isEmpty(v) ? options?.defaultCurrency : String(v).toUpperCase()),
          z
            .string()
            .regex(/^[A-Z]{3}$/)
            .refine((v) => !options?.currencies?.length || options.currencies.includes(v), 'Currency not allowed'),
        ),
      });
    case 'list': {
      const shape: Record<string, z.ZodType> = {};
      for (const sub of options?.fields ?? []) {
        const schema = valueSchema(sub.type, sub.options);
        shape[sub.key] = sub.required ? schema : z.preprocess((v) => (isEmpty(v) ? undefined : v), schema.optional());
      }
      return z.array(z.strictObject(shape)).max(500);
    }
  }
}

/** Returns normalised values; a null entry means "clear this field". */
export function validateData(db: Db, collection: Collection, data: Data, requireAll: boolean): Data {
  const fields = new Map(collection.fields.map((f) => [f.key, f]));
  const out: Data = {};
  const errors: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    const field = fields.get(key);
    if (!field) errors.push(`${key}: unknown field`);
    else if (isEmpty(value)) {
      if (field.required) errors.push(`${key}: required`);
      else out[key] = null;
    } else {
      const parsed = valueSchema(field.type, field.options).safeParse(value);
      if (!parsed.success) errors.push(...parsed.error.issues.map((i) => `${[key, ...i.path].join('.')}: ${i.message}`));
      else if (field.type === 'reference') {
        const ref = db.prepare('SELECT c.slug, c.id FROM items i JOIN collections c ON c.id = i.collection_id WHERE i.id = ?').get(parsed.data) as
          | { slug: string; id: string }
          | undefined;
        const want = field.options?.collection;
        if (!ref || (want && want !== ref.slug && want !== ref.id)) errors.push(`${key}: referenced item not found`);
        else out[key] = parsed.data;
      } else out[key] = parsed.data;
    }
  }
  if (requireAll) for (const f of collection.fields) if (f.required && isEmpty(data[f.key])) errors.push(`${f.key}: required`);
  if (errors.length) throw new AppError(422, 'Invalid item data', errors);
  return out;
}

const clean = (data: Data): Data => Object.fromEntries(Object.entries(data).filter(([, v]) => !isEmpty(v)));

/** JSON schema handed to the model for extraction, derived from the fields (R-5.3). */
export function extractionSchema(collection: Collection): Record<string, unknown> {
  const of = (type: FieldType, options: FieldOptions | null | undefined): Record<string, unknown> => {
    switch (type) {
      case 'number':
        return { type: 'number' };
      case 'boolean':
        return { type: 'boolean' };
      case 'date':
        return { type: 'string', format: 'date' };
      case 'url':
        return { type: 'string', format: 'uri' };
      case 'enum':
        return { type: 'string', enum: options?.values ?? [] };
      case 'multi_select':
        return { type: 'array', items: { type: 'string', enum: options?.values ?? [] } };
      case 'money':
        return { type: 'object', additionalProperties: false, required: ['amount'], properties: { amount: { type: 'number' }, currency: { type: 'string' } } };
      case 'list':
        return {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: (options?.fields ?? []).filter((f) => f.required).map((f) => f.key),
            properties: Object.fromEntries((options?.fields ?? []).map((f) => [f.key, { ...of(f.type, f.options), description: f.label }])),
          },
        };
      default:
        return { type: 'string' };
    }
  };
  const fields = collection.fields.filter((f) => f.type !== 'reference');
  return {
    type: 'object',
    additionalProperties: false,
    required: fields.filter((f) => f.required).map((f) => f.key),
    properties: Object.fromEntries(fields.map((f) => [f.key, { ...of(f.type, f.options), description: f.label }])),
  };
}

// ---------- dedupe ----------

export const normalise = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    // "+", "#" and a decimal point carry meaning: C, C++ and C# differ, and so do 1.5 and 15.
    .replace(/(?<!\p{N})\.|\.(?!\p{N})/gu, '')
    .replace(/[^\p{L}\p{N}+#.]+/gu, '');

export function dedupeKey(collection: Collection, title: string, data: Data): string | null {
  const parts = collection.dedupeKeyFields.map((k) => {
    const v = data[k];
    return isEmpty(v) ? '' : normalise(typeof v === 'object' ? JSON.stringify(v) : String(v));
  });
  if (parts.length && parts.every(Boolean)) return parts.join('|');
  const t = normalise(title);
  return t ? `title:${t}` : null;
}

/** Stored keys follow the collection's current key fields. */
export function recomputeDedupeKeys(db: Db, collection: Collection): void {
  const rows = db.prepare('SELECT id, title, data_json, dedupe_key FROM items WHERE collection_id = ?').all(collection.id) as {
    id: string;
    title: string;
    data_json: string;
    dedupe_key: string | null;
  }[];
  const update = db.prepare('UPDATE items SET dedupe_key = ? WHERE id = ?');
  for (const row of rows) {
    const key = dedupeKey(collection, row.title, JSON.parse(row.data_json) as Data);
    if (key !== row.dedupe_key) update.run(key, row.id);
  }
}

export function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** Groups of likely duplicates: same dedupe key, or near-identical title. */
export function findDuplicates(db: Db, collection: Collection): { reason: 'key' | 'title'; items: Item[] }[] {
  const rows = db
    .prepare('SELECT * FROM items WHERE collection_id = ? AND merged_into_id IS NULL ORDER BY created_at LIMIT 2000')
    .all(collection.id) as ItemRow[];
  const groups: { reason: 'key' | 'title'; items: Item[] }[] = [];
  const used = new Set<string>();
  const grams = rows.map((r) => bigrams(normalise(r.title)));
  rows.forEach((row, i) => {
    if (used.has(row.id)) return;
    const mine = grams[i]!;
    let reason: 'key' | 'title' = 'key';
    const same = rows.slice(i + 1).filter((other, offset) => {
      if (used.has(other.id)) return false;
      if (row.dedupe_key && row.dedupe_key === other.dedupe_key) return true;
      const theirs = grams[i + 1 + offset]!;
      let shared = 0;
      for (const g of mine) if (theirs.has(g)) shared++;
      const similar = mine.size + theirs.size > 0 && (2 * shared) / (mine.size + theirs.size) >= 0.85;
      if (similar) reason = 'title';
      return similar;
    });
    if (same.length === 0) return;
    for (const r of [row, ...same]) used.add(r.id);
    groups.push({ reason, items: [row, ...same].map((r) => toItem(collection, r)) });
  });
  return groups;
}

// ---------- items ----------

function toItem(collection: Collection, r: ItemRow): Item {
  return {
    id: r.id,
    collectionId: r.collection_id,
    status: collection.statuses.find((s) => s.id === r.status_id)?.key ?? null,
    title: r.title,
    data: JSON.parse(r.data_json) as Data,
    mergedIntoId: r.merged_into_id,
    reviewed: r.reviewed === 1,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function itemRow(db: Db, itemId: string, collectionId?: string): ItemRow {
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId) as ItemRow | undefined;
  if (!row || (collectionId && row.collection_id !== collectionId)) throw notFound('Item');
  return row;
}

export function getItem(db: Db, collection: Collection, itemId: string): Item {
  return toItem(collection, itemRow(db, itemId, collection.id));
}

export function statusId(collection: Collection, key: string | null | undefined): string | null {
  if (!key) return null;
  const status = collection.statuses.find((s) => s.key === key);
  if (!status) throw new AppError(422, `Unknown status "${key}"`);
  return status.id;
}

function searchText(value: unknown): string {
  if (value && typeof value === 'object') return Object.values(value).map(searchText).join(' ');
  return String(value ?? '');
}
const reindex = (db: Db, id: string, title: string, data: Data) => indexDoc(db, 'item', id, title, searchText(data));

function addRevision(db: Db, itemId: string, version: number, data: unknown, actor: string, summary: string): void {
  db.prepare('INSERT INTO item_revisions (id, item_id, version, data_json, actor, change_summary, created_at) VALUES (?,?,?,?,?,?,?)').run(
    newId(),
    itemId,
    version,
    JSON.stringify(data),
    actor,
    summary,
    now(),
  );
}

export function createItem(db: Db, collection: Collection, input: { title: string; data: Data; status?: string | null }, actor: string): string {
  const data = clean(validateData(db, collection, input.data, true));
  const status = input.status ? statusId(collection, input.status) : (collection.statuses[0]?.id ?? null);
  const id = newId();
  const at = now();
  db.transaction(() => {
    db.prepare(
      'INSERT INTO items (id, collection_id, status_id, title, data_json, dedupe_key, reviewed, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run(id, collection.id, status, input.title, JSON.stringify(data), dedupeKey(collection, input.title, data), actor.startsWith('user:') ? 1 : 0, at, at);
    // `statusSet` tells a chosen status from the default one, so that a chosen one is protected as a hand edit.
    const chosen = input.status ? { statusSet: true } : {};
    addRevision(db, id, 1, { title: input.title, status: input.status ?? collection.statuses[0]?.key ?? null, data, ...chosen }, actor, 'created');
    reindex(db, id, input.title, data);
  })();
  return id;
}

/** `version` enables optimistic concurrency (E17); omit it only for automated writes inside a transaction. */
export function updateItem(
  db: Db,
  collection: Collection,
  itemId: string,
  patch: { version?: number; title?: string; data?: Data; status?: string | null; reviewed?: boolean },
  actor: string,
  summary?: string,
  // Already validated: stored entries may hold options the fields no longer have.
  validated = false,
): Item {
  return db.transaction(() => {
    const row = itemRow(db, itemId, collection.id);
    if (patch.version !== undefined && patch.version !== row.version)
      throw new AppError(409, 'Item was changed by someone else', { current: toItem(collection, row) });
    if (row.merged_into_id) throw new AppError(409, 'Item was merged into another item', { mergedIntoId: row.merged_into_id });
    const before = JSON.parse(row.data_json) as Data;
    const changes = !patch.data ? {} : validated ? patch.data : validateData(db, collection, patch.data, false);
    const data = clean({ ...before, ...changes });
    const title = patch.title ?? row.title;
    const status = patch.status === undefined ? row.status_id : statusId(collection, patch.status);
    const reviewed = patch.reviewed === undefined ? row.reviewed : Number(patch.reviewed);
    const changed = [
      ...Object.keys(changes).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(data[k])),
      ...(title !== row.title ? ['title'] : []),
      ...(status !== row.status_id ? ['status'] : []),
      ...(reviewed !== row.reviewed ? ['reviewed'] : []),
    ];
    if (changed.length === 0) return toItem(collection, row);
    const version = row.version + 1;
    db.prepare('UPDATE items SET title = ?, data_json = ?, status_id = ?, reviewed = ?, dedupe_key = ?, version = ?, updated_at = ? WHERE id = ?').run(
      title,
      JSON.stringify(data),
      status,
      reviewed,
      dedupeKey(collection, title, data),
      version,
      now(),
      itemId,
    );
    const statusKey = collection.statuses.find((s) => s.id === status)?.key ?? null;
    addRevision(db, itemId, version, { title, status: statusKey, data }, actor, summary ?? `changed ${changed.join(', ')}`);
    reindex(db, itemId, title, data);
    return toItem(collection, itemRow(db, itemId));
  })();
}

/** Lists and multi-selects accumulate; `overwrite` decides which scalar wins. */
function combine(collection: Collection, base: Data, incoming: Data, overwrite: boolean): Data {
  const out: Data = { ...base };
  for (const field of collection.fields) {
    const next = incoming[field.key];
    if (isEmpty(next)) continue;
    const prev = out[field.key];
    if ((field.type === 'list' || field.type === 'multi_select') && Array.isArray(prev)) {
      const seen = new Set(prev.map((v) => JSON.stringify(v)));
      out[field.key] = [...prev, ...(next as unknown[]).filter((v) => !seen.has(JSON.stringify(v)))];
    } else if (isEmpty(prev) || (overwrite && !(prev === true && next === false))) out[field.key] = next;
  }
  return out;
}

function survivor(db: Db, itemId: string): ItemRow {
  let row = itemRow(db, itemId);
  const seen = new Set<string>();
  while (row.merged_into_id && !seen.has(row.id)) {
    seen.add(row.id);
    row = itemRow(db, row.merged_into_id);
  }
  return row;
}

export function findByDedupe(db: Db, collection: Collection, title: string, data: Data): string | null {
  const keys = [dedupeKey(collection, title, data), dedupeKey({ ...collection, dedupeKeyFields: [] }, title, data)];
  for (const key of keys) {
    if (!key) continue;
    const row = db
      .prepare('SELECT id FROM items WHERE collection_id = ? AND dedupe_key = ? ORDER BY merged_into_id IS NOT NULL, created_at LIMIT 1')
      .get(collection.id, key) as { id: string } | undefined;
    if (row) return survivor(db, row.id).id;
  }
  return null;
}

/** Add-or-update used by automation: consolidates findings on one item and keeps history. */
export function upsertItem(
  db: Db,
  collection: Collection,
  input: { title: string; data: Data; status?: string },
  actor: string,
): { id: string; created: boolean; changed: string[] } {
  const data = clean(validateData(db, collection, input.data, false));
  const existing = findByDedupe(db, collection, input.title, data);
  if (!existing) return { id: createItem(db, collection, { ...input, data }, actor), created: true, changed: Object.keys(data) };
  return updateFromFinding(db, collection, existing, data, actor);
}

/**
 * What the owner set by hand on this item or on items merged into it, taken from the revision
 * history, plus every list entry the item has ever held.
 */
function handEdits(db: Db, itemId: string, defaultStatus: string | null): { fields: Set<string>; status: boolean; listed: Map<string, Set<string>> } {
  const rows = db
    .prepare(
      `WITH RECURSIVE m(id) AS (SELECT ? UNION SELECT i.id FROM items i JOIN m ON i.merged_into_id = m.id)
     SELECT r.item_id AS itemId, r.actor, r.data_json FROM item_revisions r JOIN m ON m.id = r.item_id ORDER BY r.item_id, r.version`,
    )
    .all(itemId) as { itemId: string; actor: string; data_json: string }[];
  const out = { fields: new Set<string>(), status: false, listed: new Map<string, Set<string>>() };
  const previous = new Map<string, { data: Data; status?: string | null }>();
  for (const row of rows) {
    const snapshot = JSON.parse(row.data_json) as { data: Data; status?: string | null; statusSet?: boolean; mergedFrom?: string };
    const before = previous.get(row.itemId);
    // A merge combines values that already have their own history.
    if (row.actor.startsWith('user:') && !snapshot.mergedFrom) {
      for (const key of new Set([...Object.keys(before?.data ?? {}), ...Object.keys(snapshot.data)])) {
        if (JSON.stringify(before?.data[key]) !== JSON.stringify(snapshot.data[key])) out.fields.add(key);
      }
      // At creation: chosen explicitly, or (older revisions have no flag) not the default.
      const chosen = before ? before.status !== snapshot.status : snapshot.statusSet || snapshot.status !== defaultStatus;
      if (snapshot.status !== undefined && chosen) out.status = true;
    }
    for (const [key, value] of Object.entries(snapshot.data)) {
      if (!Array.isArray(value)) continue;
      const seen = out.listed.get(key) ?? new Set<string>();
      for (const entry of value) seen.add(JSON.stringify(entry));
      out.listed.set(key, seen);
    }
    previous.set(row.itemId, { data: snapshot.data, status: snapshot.status ?? before?.status });
  }
  return out;
}

/** Records a finding that lost against a hand edit, once, so it stays visible in the item history. */
function keepFinding(db: Db, collection: Collection, itemId: string, finding: Data, actor: string): void {
  const summary = `kept manual value; new finding ${JSON.stringify(finding)}`.slice(0, 2000);
  if (db.prepare('SELECT 1 FROM item_revisions WHERE item_id = ? AND change_summary = ?').get(itemId, summary)) return;
  const row = itemRow(db, itemId, collection.id);
  const version = row.version + 1;
  db.prepare('UPDATE items SET reviewed = 0, version = ?, updated_at = ? WHERE id = ?').run(version, now(), itemId);
  const status = collection.statuses.find((s) => s.id === row.status_id)?.key ?? null;
  addRevision(db, itemId, version, { title: row.title, status, data: JSON.parse(row.data_json) as Data, finding }, actor, summary);
}

/** Automated update: hand edits win over findings (R-5.6); new list entries still accumulate. */
export function updateFromFinding(db: Db, collection: Collection, itemId: string, data: Data, actor: string, status?: string) {
  return db.transaction(() => {
    const before = JSON.parse(itemRow(db, itemId, collection.id).data_json) as Data;
    const incoming = clean(validateData(db, collection, data, false));
    const hand = handEdits(db, itemId, collection.statuses[0]?.key ?? null);
    const withheld: Data = {};
    for (const field of collection.fields) {
      const next = incoming[field.key];
      if (isEmpty(next) || !hand.fields.has(field.key)) continue;
      if (field.type === 'list' || field.type === 'multi_select') {
        // Entries the owner removed or corrected do not come back.
        incoming[field.key] = (next as unknown[]).filter((v) => !hand.listed.get(field.key)?.has(JSON.stringify(v)));
      } else if (JSON.stringify(before[field.key]) !== JSON.stringify(next)) {
        withheld[field.key] = next;
        delete incoming[field.key];
      }
    }
    const merged = combine(collection, before, incoming, true);
    const changed = Object.keys(merged).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(merged[k]));
    const nextStatus = hand.status ? undefined : status;
    const statusKept = hand.status && !!status && statusId(collection, status) !== itemRow(db, itemId).status_id;
    if (changed.length || nextStatus) {
      const patch = Object.fromEntries(changed.map((k) => [k, merged[k]]));
      updateItem(db, collection, itemId, { data: patch, status: nextStatus, ...(changed.length ? { reviewed: false } : {}) }, actor, undefined, true);
    }
    if (Object.keys(withheld).length) keepFinding(db, collection, itemId, withheld, actor);
    // `changed` lists only values that disagree with an earlier one: those are contradictions.
    return {
      id: itemId,
      created: false,
      changed: [...changed.filter((k) => !isEmpty(before[k]) && !Array.isArray(before[k])), ...Object.keys(withheld)],
      written: changed,
      kept: [...Object.keys(withheld), ...(statusKept ? ['status'] : [])],
    };
  })();
}

export function addSource(
  db: Db,
  itemId: string,
  source: {
    sessionId: string;
    messageId?: string | null;
    role: 'origin' | 'update' | 'contradiction' | 'research';
    ruleRunId?: string | null;
    fieldKey?: string | null;
    charStart?: number | null;
    charEnd?: number | null;
    excerpt?: string | null;
  },
): void {
  db.prepare(
    'INSERT INTO item_sources (id, item_id, session_id, message_id, role, rule_run_id, field_key, char_start, char_end, excerpt, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    newId(),
    itemId,
    source.sessionId,
    source.messageId ?? null,
    source.role,
    source.ruleRunId ?? null,
    source.fieldKey ?? null,
    source.charStart ?? null,
    source.charEnd ?? null,
    source.excerpt ?? null,
    now(),
  );
}

export function mergeItems(db: Db, collection: Collection, winnerId: string, loserId: string, actor: string, version?: number): Item {
  if (winnerId === loserId) throw new AppError(422, 'Cannot merge an item into itself');
  return db.transaction(() => {
    const winner = itemRow(db, winnerId, collection.id);
    const loser = itemRow(db, loserId, collection.id);
    if (winner.merged_into_id || loser.merged_into_id) throw new AppError(409, 'Item already merged');
    if (version !== undefined && version !== winner.version)
      throw new AppError(409, 'Item was changed by someone else', { current: toItem(collection, winner) });
    const data = combine(collection, JSON.parse(winner.data_json) as Data, JSON.parse(loser.data_json) as Data, false);
    const next = winner.version + 1;
    db.prepare('UPDATE items SET data_json = ?, dedupe_key = ?, version = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(data),
      dedupeKey(collection, winner.title, data),
      next,
      now(),
      winnerId,
    );
    addRevision(db, winnerId, next, { title: winner.title, data, mergedFrom: loserId }, actor, `merged ${loser.title}`);
    db.prepare('UPDATE item_sources SET item_id = ? WHERE item_id = ?').run(winnerId, loserId);
    db.prepare('UPDATE items SET merged_into_id = ?, version = version + 1, updated_at = ? WHERE id = ?').run(winnerId, now(), loserId);
    addRevision(db, loserId, loser.version + 1, { title: loser.title, data: JSON.parse(loser.data_json) }, actor, `merged into ${winner.title}`);
    reindex(db, winnerId, winner.title, data);
    removeDoc(db, 'item', loserId);
    return toItem(collection, itemRow(db, winnerId));
  })();
}

export function deleteItem(db: Db, collection: Collection, itemId: string): void {
  itemRow(db, itemId, collection.id);
  db.transaction(() => {
    const ids = db
      .prepare('WITH RECURSIVE m(id) AS (SELECT ? UNION SELECT i.id FROM items i JOIN m ON i.merged_into_id = m.id) SELECT id FROM m')
      .all(itemId) as { id: string }[];
    for (const { id } of ids) {
      removeDoc(db, 'item', id);
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
    }
  })();
}

// ---------- querying and export ----------

function fieldValue(item: Item, field: string): unknown {
  if (field === 'title') return item.title;
  if (field === 'status') return item.status;
  if (field === 'reviewed') return item.reviewed;
  if (field === 'created_at') return item.createdAt;
  if (field === 'updated_at') return item.updatedAt;
  return item.data[field];
}

const money = (v: unknown): v is { amount: number; currency: string } => !!v && typeof v === 'object' && 'amount' in v && 'currency' in v;

/** null when not comparable, e.g. money in different currencies (E15). */
function compare(a: unknown, b: unknown): number | null {
  if (money(a)) {
    if (money(b)) return a.currency === b.currency ? a.amount - b.amount : null;
    return typeof b === 'number' ? a.amount - b : null;
  }
  if (typeof a === 'number') return typeof b === 'number' || typeof b === 'string' ? a - Number(b) : null;
  if (typeof a === 'boolean') return Number(a) - Number(b === true || b === 'true');
  return String(a).localeCompare(String(b));
}

const text = (v: unknown): string => (v && typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Filtered and sorted items, without paging. */
export function selectItems(db: Db, collection: Collection, query: ItemQuery): Item[] {
  const rows = db.prepare('SELECT * FROM items WHERE collection_id = ? AND merged_into_id IS NULL').all(collection.id) as ItemRow[];
  const q = query.q?.toLocaleLowerCase();
  const items = rows
    .map((r) => toItem(collection, r))
    .filter((item) => {
      if (query.status && item.status !== query.status) return false;
      if (query.reviewed !== undefined && item.reviewed !== query.reviewed) return false;
      if (q && !`${item.title} ${searchText(item.data)}`.toLocaleLowerCase().includes(q)) return false;
      return query.filters.every((f) => {
        const v = fieldValue(item, f.field);
        if (f.op === 'exists') return !isEmpty(v);
        if (f.op === 'not_exists') return isEmpty(v);
        if (isEmpty(v)) return f.op === 'ne';
        if (f.op === 'contains') return text(v).toLocaleLowerCase().includes(text(f.value).toLocaleLowerCase());
        const c = compare(v, f.value);
        if (f.op === 'ne') return c !== 0;
        if (c === null) return false;
        return { eq: c === 0, gt: c > 0, gte: c >= 0, lt: c < 0, lte: c <= 0 }[f.op];
      });
    });
  const sign = query.dir === 'asc' ? 1 : -1;
  return items.sort((a, b) => {
    const x = fieldValue(a, query.sort);
    const y = fieldValue(b, query.sort);
    if (isEmpty(x) || isEmpty(y)) return Number(isEmpty(x)) - Number(isEmpty(y));
    // Money sorts by currency first: amounts are only compared within one currency.
    if (money(x) && money(y) && x.currency !== y.currency) return x.currency.localeCompare(y.currency);
    return sign * (compare(x, y) ?? 0);
  });
}

export function groupItems(items: Item[], field: string): { key: string; items: Item[] }[] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const v = fieldValue(item, field);
    for (const part of Array.isArray(v) && v.length ? v : [v]) {
      const key = isEmpty(part) ? '' : money(part) ? part.currency : text(part);
      const group = groups.get(key);
      if (group) group.push(item);
      else groups.set(key, [item]);
    }
  }
  return [...groups].map(([key, list]) => ({ key, items: list }));
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let out = money(value) ? `${value.amount} ${value.currency}` : text(value);
  // A leading formula character would be executed by spreadsheet programs.
  if (typeof value !== 'number' && /^[=+\-@\t\r\n＝＋－＠]/.test(out)) out = `'${out}`;
  return /[",\r\n;]/.test(out) ? `"${out.replaceAll('"', '""')}"` : out;
}

export function toCsv(collection: Collection, items: Item[]): string {
  const head = ['id', 'title', 'status', 'reviewed', ...collection.fields.map((f) => f.key), 'created_at', 'updated_at'];
  const rows = items.map((i) => [i.id, i.title, i.status, i.reviewed, ...collection.fields.map((f) => i.data[f.key]), i.createdAt, i.updatedAt]);
  return `${[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
