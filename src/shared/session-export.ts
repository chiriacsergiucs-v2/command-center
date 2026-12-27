import { z } from 'zod';

/** `session-export/v1` (spec section 3.3). Shared by the server and the web client. */
export const SESSION_EXPORT_SCHEMA = 'session-export/v1';
export const MAX_MESSAGES_PER_REQUEST = 2000;
export const MAX_MESSAGE_BYTES = 200 * 1024;

const utc = z.iso.datetime();
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((v) => v?.trim() || null);
export const tagSchema = z.string().trim().min(1).max(60);
export const tagsSchema = z.array(tagSchema).max(50);
export const sourceSlugSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export const exportMessageSchema = z.object({
  index: z.int().min(0),
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z
    .string()
    .max(MAX_MESSAGE_BYTES)
    .refine((v) => new TextEncoder().encode(v).length <= MAX_MESSAGE_BYTES, 'Message content exceeds 200 KB'),
  created_at: utc.nullish().transform((v) => v ?? null),
  model: optionalText(200),
});

export const sessionExportSchema = z
  .object({
    schema: z.literal(SESSION_EXPORT_SCHEMA),
    source: z.object({ id: sourceSlugSchema, label: z.string().max(200).nullish() }),
    session: z.object({
      external_id: z.string().min(1).max(200),
      revision: z.int().min(1),
      status: z.enum(['active', 'archived']),
      title: optionalText(500),
      started_at: utc,
      ended_at: utc.nullish().transform((v) => v ?? null),
      project: optionalText(200),
      repo: optionalText(200),
      workspace: optionalText(200),
      tags: tagsSchema.default([]),
      metadata: z
        .object({ model: optionalText(200), client_version: optionalText(200) })
        .nullish()
        .transform((v) => v ?? { model: null, client_version: null }),
    }),
    messages: z.array(exportMessageSchema).max(MAX_MESSAGES_PER_REQUEST),
    mode: z.enum(['full', 'patch']),
    base_revision: z.int().min(1).nullish(),
    content_hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullish(),
  })
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    let previous = -1;
    value.messages.forEach((m, i) => {
      // full: 0..n-1; patch: strictly ascending (gaps against stored messages are checked on merge)
      if (value.mode === 'full' ? m.index !== i : m.index <= previous) issue(['messages', i, 'index'], 'Message indexes are not continuous');
      previous = m.index;
    });
    if (value.mode === 'patch') {
      if (value.base_revision == null) issue(['base_revision'], 'base_revision is required for patch');
      else if (value.base_revision >= value.session.revision) issue(['base_revision'], 'base_revision must be lower than revision');
    }
  });

export type SessionExport = z.input<typeof sessionExportSchema>;
export type ParsedSessionExport = z.output<typeof sessionExportSchema>;

/** Key-sorted JSON. `content_hash` is the SHA-256 hex of canonicalJson({ session, messages }) as sent. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
