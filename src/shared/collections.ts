import { z } from 'zod';

export const fieldTypes = ['text', 'long_text', 'number', 'money', 'date', 'url', 'enum', 'boolean', 'multi_select', 'reference', 'entity', 'list'] as const;
export type FieldType = (typeof fieldTypes)[number];

const key = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, 'Lowercase letters, digits and _ only');
const label = z.string().trim().min(1).max(100);
const currency = z.string().regex(/^[A-Z]{3}$/);

const baseOptions = {
  values: z.array(z.string().min(1).max(100)).max(200).optional(),
  currencies: z.array(currency).max(50).optional(),
  defaultCurrency: currency.optional(),
};

/** Sub-fields of a list of records; lists and references cannot nest. */
export const subFieldSchema = z.object({
  key,
  label,
  type: z.enum(fieldTypes).exclude(['list', 'reference']),
  required: z.boolean().default(false),
  options: z.object(baseOptions).optional(),
});

export const fieldOptionsSchema = z.object({
  ...baseOptions,
  /** reference: slug of the collection referenced items must belong to */
  collection: z.string().max(60).optional(),
  /** list: record schema */
  fields: z.array(subFieldSchema).max(30).optional(),
});
export type FieldOptions = z.infer<typeof fieldOptionsSchema>;

export const fieldSchema = z
  .object({ key, label, type: z.enum(fieldTypes), required: z.boolean().default(false), options: fieldOptionsSchema.nullish() })
  .superRefine((f, ctx) => {
    if ((f.type === 'enum' || f.type === 'multi_select') && !f.options?.values?.length)
      ctx.addIssue({ code: 'custom', message: `${f.type} needs options.values` });
    if (f.type === 'list' && !f.options?.fields?.length) ctx.addIssue({ code: 'custom', message: 'list needs options.fields' });
  });
export type FieldInput = z.infer<typeof fieldSchema>;

export const statusSchema = z.object({ key, label, isTerminal: z.boolean().default(false) });
export type StatusInput = z.infer<typeof statusSchema>;

export const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/);

export const collectionSchema = z.object({
  slug: slugSchema,
  name: label,
  description: z.string().max(2000).nullish(),
  extractionInstructions: z.string().max(20_000).nullish(),
  dedupeKeyFields: z.array(key).max(10).default([]),
  fields: z.array(fieldSchema).max(60).default([]),
  statuses: z.array(statusSchema).max(30).default([]),
});
export type CollectionInput = z.infer<typeof collectionSchema>;

export const collectionPatchSchema = z.object({
  name: label.optional(),
  description: z.string().max(2000).nullish(),
  extractionInstructions: z.string().max(20_000).nullish(),
  dedupeKeyFields: z.array(key).max(10).optional(),
});

export const filterSchema = z.object({
  field: z.string().max(60),
  op: z.enum(['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists', 'not_exists']),
  value: z.unknown().optional(),
});
export type ItemFilter = z.infer<typeof filterSchema>;

export const itemQuerySchema = z.object({
  q: z.string().max(200).optional(),
  status: z.string().max(60).optional(),
  reviewed: z.boolean().optional(),
  filters: z.array(filterSchema).max(20).default([]),
  sort: z.string().max(60).default('updated_at'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  groupBy: z.string().max(60).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  offset: z.number().int().min(0).default(0),
});
export type ItemQuery = z.infer<typeof itemQuerySchema>;

export const viewSchema = z.object({
  name: label,
  layout: z.enum(['table', 'cards', 'list']),
  config: z
    .object({
      filters: z.array(filterSchema).max(20).default([]),
      sort: z.string().max(60).optional(),
      dir: z.enum(['asc', 'desc']).optional(),
      groupBy: z.string().max(60).optional(),
      columns: z.array(z.string().max(60)).max(70).optional(),
    })
    .default({ filters: [] }),
});

const itemData = z.record(z.string(), z.unknown());
export const itemCreateSchema = z.object({
  title: z.string().trim().min(1).max(300),
  data: itemData.default({}),
  status: z.string().max(60).nullish(),
});
export const itemPatchSchema = z.object({
  version: z.number().int().min(1),
  title: z.string().trim().min(1).max(300).optional(),
  data: itemData.optional(),
  status: z.string().max(60).nullish(),
  reviewed: z.boolean().optional(),
});
export const mergeSchema = z.object({ loserId: z.string().min(1), version: z.number().int().min(1).optional() });

export interface Field {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: FieldOptions | null;
  position: number;
}
export interface Status {
  id: string;
  key: string;
  label: string;
  position: number;
  isTerminal: boolean;
}
export interface Collection {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  extractionInstructions: string | null;
  isTemplateSeed: boolean;
  dedupeKeyFields: string[];
  createdAt: string;
  updatedAt: string;
  fields: Field[];
  statuses: Status[];
}
export interface Item {
  id: string;
  collectionId: string;
  status: string | null;
  title: string;
  data: Record<string, unknown>;
  mergedIntoId: string | null;
  reviewed: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
