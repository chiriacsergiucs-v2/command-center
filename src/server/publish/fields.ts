import { z } from 'zod';
import { type PublishedValue, type PublishField, type PublishFieldType, publishFieldsSchema } from '../../shared/publish.js';
import { canonicalJson } from '../../shared/session-export.js';
import { type Db, sha256 } from '../db.js';
import { AppError } from '../errors.js';

const DEFAULTS: PublishField[] = [
  { key: 'summary', label: 'Summary', type: 'text', required: true, description: 'What the session was about and what was done.' },
  { key: 'decisions', label: 'Decisions', type: 'list', required: true, description: 'Decisions made, one per entry. Empty list if none.' },
  { key: 'open_tasks', label: 'Open tasks', type: 'list', required: true, description: 'Work still to do, one per entry. Empty list if none.' },
  { key: 'links', label: 'Links', type: 'list', required: false, description: 'Related URLs: pull requests, issues, pages.' },
];

export function listPublishFields(db: Db): { version: string; fields: PublishField[] } {
  const rows = db.prepare('SELECT key, label, type, required, description FROM publish_fields ORDER BY position, key').all() as (Omit<
    PublishField,
    'required'
  > & { required: number })[];
  const fields = rows.map((r) => ({ ...r, required: r.required === 1 }));
  return { version: sha256(canonicalJson(fields)).slice(0, 16), fields };
}

export function savePublishFields(db: Db, fields: PublishField[]): void {
  publishFieldsSchema.parse({ fields });
  db.transaction(() => {
    db.prepare('DELETE FROM publish_fields').run();
    const insert = db.prepare('INSERT INTO publish_fields (key, label, type, required, description, position) VALUES (?,?,?,?,?,?)');
    for (const [i, f] of fields.entries()) insert.run(f.key, f.label, f.type, f.required ? 1 : 0, f.description, i);
  })();
}

/** A new account after "delete all data" starts with the same fields as a new database. */
export function seedPublishFields(db: Db): void {
  if (!db.prepare('SELECT 1 FROM publish_fields').get()) savePublishFields(db, DEFAULTS);
}

const line = z.string().trim().min(1, 'must not be blank').max(2000);
const VALUE: Record<PublishFieldType, { schema: z.ZodType; expected: string }> = {
  text: { schema: z.string().trim().max(50_000), expected: 'text' },
  list: { schema: z.array(line).max(500), expected: 'a list of non-blank strings' },
  url: { schema: z.url({ protocol: /^https?$/ }).max(2000), expected: 'an http(s) URL' },
  number: { schema: z.number(), expected: 'a number' },
  boolean: { schema: z.boolean(), expected: 'true or false' },
};

/**
 * Checks the sent values against the definitions. A required list may be empty: that says "none",
 * where leaving it out does not.
 */
export function validatePublished(definitions: PublishField[], values: unknown): PublishedValue[] {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    throw new AppError(422, 'Invalid published fields', ['fields: expected an object']);
  }
  const sent = values as Record<string, unknown>;
  const errors = Object.keys(sent)
    .filter((key) => !definitions.some((f) => f.key === key))
    .map((key) => `${key}: unknown field`);
  const out: PublishedValue[] = [];
  for (const { key, label, type, required } of definitions) {
    const value = Object.hasOwn(sent, key) ? sent[key] : undefined;
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
      if (required) errors.push(`${key}: required`);
      continue;
    }
    const parsed = VALUE[type].schema.safeParse(value);
    if (parsed.success) out.push({ key, label, type, value: parsed.data as PublishedValue['value'] });
    else errors.push(`${key}: expected ${VALUE[type].expected}`);
  }
  if (errors.length) throw new AppError(422, 'Invalid published fields', errors);
  return out;
}
