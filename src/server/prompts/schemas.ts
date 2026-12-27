import { z } from 'zod';
import { VARIABLE_NAME } from '../../shared/compose.js';
import { COMPONENT_KINDS, SNIPPET_KINDS, type Component } from '../../shared/prompts.js';

export const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const title = z.string().trim().min(1).max(200);
export const body = z.string().max(200_000);
export const variableName = z.string().regex(VARIABLE_NAME);
export const variable = z.object({ name: variableName, default: z.string().max(20_000).optional(), description: z.string().max(500).optional() });
export const variables = z.array(variable).max(100);
export const values = z.record(variableName, z.string().max(100_000));
export const span = z.object({ start: z.number().int().min(0), end: z.number().int().min(0), reason: z.string().max(200).optional() });
export const spans = z.array(span).max(200);
export const tags = z.array(z.string().trim().min(1).max(60)).max(30);
export const category = z.string().trim().max(100).nullable();
export const snippetKind = z.enum(SNIPPET_KINDS);

export const component: z.ZodType<Component> = z.lazy(() =>
  z.object({
    id,
    kind: z.enum(COMPONENT_KINDS),
    refId: id.nullish(),
    text: body.nullish(),
    condition: z.string().max(500).nullish(),
    requires: id.nullish(),
    params: values.optional(),
    children: z.array(component).max(200).optional(),
  }),
);
export const components = z.array(component).max(200);
