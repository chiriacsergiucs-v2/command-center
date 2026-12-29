import { z } from 'zod';

export const publishFieldTypes = ['text', 'list', 'url', 'number', 'boolean'] as const;
export type PublishFieldType = (typeof publishFieldTypes)[number];

export const publishFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, 'Lowercase letters, digits and _ only'),
  label: z.string().trim().min(1).max(100),
  type: z.enum(publishFieldTypes),
  required: z.boolean().default(false),
  description: z.string().trim().max(500).default(''),
});
export type PublishField = z.infer<typeof publishFieldSchema>;

export const publishFieldsSchema = z.object({
  fields: z
    .array(publishFieldSchema)
    .max(40)
    .refine((list) => new Set(list.map((f) => f.key)).size === list.length, 'Field keys must be unique'),
});

export interface PublishedValue {
  key: string;
  label: string;
  type: PublishFieldType;
  value: string | string[] | number | boolean;
}
export interface Published {
  revision: number;
  fields_version: string;
  published_at: string;
  fields: PublishedValue[];
}
