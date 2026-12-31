import { z } from 'zod';

export const MAX_CONDITION_DEPTH = 8;

export const metadataKeys = [
  'title',
  'status',
  'source',
  'workspace',
  'model',
  'client_version',
  'started_at',
  'ended_at',
  'updated_at',
  'message_count',
] as const;

export const targetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prompt') }),
  z.object({ kind: z.literal('response') }),
  z.object({ kind: z.literal('conversation') }),
  z.object({ kind: z.literal('metadata'), key: z.enum(metadataKeys) }),
  z.object({ kind: z.literal('project') }),
  z.object({ kind: z.literal('repository') }),
  z.object({ kind: z.literal('tags') }),
  /** Previously extracted data: field of items linked to this session. */
  z.object({ kind: z.literal('field'), collection: z.string().max(60), field: z.string().max(60) }),
]);
export type Target = z.infer<typeof targetSchema>;

export const textOperators = ['contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'regex'] as const;
export const numberOperators = ['lt', 'lte', 'gt', 'gte', 'eq'] as const;

export type Condition =
  | { type: 'and'; children: Condition[] }
  | { type: 'or'; children: Condition[] }
  | { type: 'not'; child: Condition }
  | { type: 'text'; target: Target; operator: (typeof textOperators)[number]; value: string; caseSensitive?: boolean }
  | { type: 'exists'; target: Target; operator: 'exists' | 'not_exists' }
  | { type: 'number'; target: Target; operator: (typeof numberOperators)[number]; value: number }
  | { type: 'date'; target: Target; operator: 'before' | 'after'; value: string }
  | { type: 'date'; target: Target; operator: 'within_days'; value: number }
  | { type: 'semantic'; target: Target; prompt: string };

export type SemanticCondition = Extract<Condition, { type: 'semantic' }>;

const validRegex = (source: string): boolean => {
  try {
    // The flag every run uses: without it `\-` and `[\w-.]` pass here and fail at run time.
    new RegExp(source, 'u');
    return true;
  } catch {
    return false;
  }
};

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.discriminatedUnion('type', [
      z.object({ type: z.enum(['and', 'or']), children: z.array(conditionSchema).min(1).max(50) }),
      z.object({ type: z.literal('not'), child: conditionSchema }),
      z
        .object({
          type: z.literal('text'),
          target: targetSchema,
          operator: z.enum(textOperators),
          value: z.string().min(1).max(1000),
          caseSensitive: z.boolean().optional(),
        })
        .refine((c) => c.operator !== 'regex' || validRegex(c.value), 'Invalid regular expression'),
      z.object({ type: z.literal('exists'), target: targetSchema, operator: z.enum(['exists', 'not_exists']) }),
      z.object({ type: z.literal('number'), target: targetSchema, operator: z.enum(numberOperators), value: z.number() }),
      z.object({ type: z.literal('semantic'), target: targetSchema, prompt: z.string().trim().min(1).max(4000) }),
    ]),
    z.object({
      type: z.literal('date'),
      target: targetSchema,
      operator: z.enum(['before', 'after']),
      value: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date'),
    }),
    z.object({ type: z.literal('date'), target: targetSchema, operator: z.literal('within_days'), value: z.number().min(0).max(36_500) }),
  ]),
);

export function conditionDepth(c: Condition): number {
  if (c.type === 'and' || c.type === 'or') return 1 + Math.max(...c.children.map(conditionDepth));
  if (c.type === 'not') return 1 + conditionDepth(c.child);
  return 1;
}

const mode = z.enum(['deterministic', 'ai']).default('deterministic');
const collection = z.string().min(1).max(60);
/** Field templates may use {{title}} {{project}} {{repo}} {{date}} {{session_ref}} {{first_prompt}} {{last_response}}. */
const values = z.record(z.string(), z.unknown()).default({});
export const entityKinds = ['product', 'organisation', 'person', 'topic', 'technology', 'other'] as const;

export const actionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('add_item'), mode, collection, title: z.string().max(300).default('{{title}}'), values, status: z.string().max(60).optional() }),
  z.object({
    kind: z.literal('extract_entities'),
    mode,
    entityKinds: z.array(z.enum(entityKinds)).default([]),
    /** deterministic: every match (first capture group if any) becomes an entity of entityKinds[0] */
    pattern: z.string().max(500).refine(validRegex, 'Invalid regular expression').optional(),
  }),
  z.object({ kind: z.literal('update_item'), mode, collection, values, status: z.string().max(60).optional() }),
  z.object({ kind: z.literal('categorize'), mode, categories: z.array(z.string().min(1).max(100)).min(1).max(50) }),
  z.object({ kind: z.literal('summarize'), mode, instructions: z.string().max(4000).optional() }),
  z.object({ kind: z.literal('extract_decisions_requirements'), mode }),
  z.object({ kind: z.literal('unanswered_questions'), mode }),
  z.object({ kind: z.literal('aggregate'), mode, limit: z.number().int().min(2).max(100).default(20), instructions: z.string().max(4000).optional() }),
  z.object({ kind: z.literal('trigger_rule'), ruleId: z.string().min(1) }),
  z.object({ kind: z.literal('execute_prompt'), promptId: z.string().min(1) }),
  z.object({ kind: z.literal('notify'), title: z.string().min(1).max(300), body: z.string().max(2000).optional() }),
]);
export type Action = z.infer<typeof actionSchema>;

export const usesAi = (action: Action): boolean => action.kind === 'execute_prompt' || ('mode' in action && action.mode === 'ai');

export const ruleSchema = z.object({
  name: z.string().trim().min(1).max(200),
  scope: z.enum(['session', 'execution', 'any']).default('any'),
  enabled: z.boolean().default(true),
  condition: conditionSchema.refine((c) => conditionDepth(c) <= MAX_CONDITION_DEPTH, `Nesting is limited to ${MAX_CONDITION_DEPTH} levels`),
  actions: z.array(actionSchema).min(1).max(20),
});
export type RuleDefinition = z.infer<typeof ruleSchema>;

export const sessionFilterSchema = z.object({
  sessionIds: z.array(z.string()).max(5000).optional(),
  source: z.string().optional(),
  project: z.string().optional(),
  repo: z.string().optional(),
  tag: z.string().optional(),
  status: z.enum(['active', 'archived']).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});
export type SessionFilter = z.infer<typeof sessionFilterSchema>;

export interface EvalContext {
  prompts: string[];
  responses: string[];
  conversation: string;
  metadata: Partial<Record<(typeof metadataKeys)[number], string | number | null>>;
  project: string | null;
  repository: string | null;
  tags: string[];
  /** key "<collection slug>.<field key>" */
  fields: Record<string, unknown[]>;
}

/** null means unknown: a semantic leaf that has not been classified. */
export type Verdict = boolean | null;

export interface Trace {
  type: Condition['type'];
  result: Verdict;
  operator?: string;
  target?: Target;
  children?: Trace[];
}

export interface EvalHooks {
  /** Supplied by the server so user patterns run under a time limit. */
  regexTest(pattern: string, flags: string, input: string): boolean;
  semantic?(leaf: SemanticCondition): Verdict;
  now?: number;
}

export function targetValues(target: Target, ctx: EvalContext): unknown[] {
  switch (target.kind) {
    case 'prompt':
      return ctx.prompts;
    case 'response':
      return ctx.responses;
    case 'conversation':
      return ctx.conversation ? [ctx.conversation] : [];
    case 'metadata':
      return [ctx.metadata[target.key]];
    case 'project':
      return [ctx.project];
    case 'repository':
      return [ctx.repository];
    case 'tags':
      return ctx.tags;
    case 'field':
      return ctx.fields[`${target.collection}.${target.field}`] ?? [];
  }
}

const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);
const asText = (v: unknown): string => (typeof v === 'object' ? JSON.stringify(v) : String(v));
const asNumber = (v: unknown): number => {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && 'amount' in v) return Number((v as { amount: unknown }).amount);
  return typeof v === 'string' && v.trim() ? Number(v) : NaN;
};

/** Pure three-valued evaluation: every leaf is evaluated so the trace is complete. */
export function evaluate(condition: Condition, ctx: EvalContext, hooks: EvalHooks): Trace {
  if (condition.type === 'and' || condition.type === 'or') {
    const children = condition.children.map((c) => evaluate(c, ctx, hooks));
    const decisive = condition.type === 'or';
    const result = children.some((c) => c.result === decisive) ? decisive : children.some((c) => c.result === null) ? null : !decisive;
    return { type: condition.type, result, children };
  }
  if (condition.type === 'not') {
    const child = evaluate(condition.child, ctx, hooks);
    return { type: 'not', result: child.result === null ? null : !child.result, children: [child] };
  }
  const leaf = { type: condition.type, target: condition.target };
  if (condition.type === 'semantic') return { ...leaf, result: hooks.semantic?.(condition) ?? null };
  const found = targetValues(condition.target, ctx).flat().filter(present);
  let result: boolean;
  if (condition.type === 'exists') {
    result = found.length > 0 === (condition.operator === 'exists');
  } else if (condition.type === 'number') {
    const want = condition.value;
    result = found.map(asNumber).some((n) => ({ lt: n < want, lte: n <= want, gt: n > want, gte: n >= want, eq: n === want })[condition.operator]);
  } else if (condition.type === 'date') {
    const now = hooks.now ?? Date.now();
    result = found
      .map((v) => Date.parse(asText(v)))
      .some((t) => {
        if (Number.isNaN(t)) return false;
        if (condition.operator === 'within_days') return t <= now + 86_400_000 && now - t <= condition.value * 86_400_000;
        const want = Date.parse(condition.value);
        return condition.operator === 'before' ? t < want : t > want;
      });
  } else {
    const fold = (s: string) => (condition.caseSensitive ? s : s.toLocaleLowerCase());
    const want = fold(condition.value);
    const texts = found.map(asText);
    const op = condition.operator;
    const match = (raw: string): boolean => {
      if (op === 'regex') return hooks.regexTest(condition.value, condition.caseSensitive ? 'u' : 'iu', raw);
      const text = fold(raw);
      if (op === 'contains' || op === 'not_contains') return text.includes(want);
      if (op === 'equals' || op === 'not_equals') return text === want;
      return op === 'starts_with' ? text.startsWith(want) : text.endsWith(want);
    };
    result = op === 'not_contains' || op === 'not_equals' ? !texts.some(match) : texts.some(match);
  }
  return { ...leaf, operator: condition.operator, result };
}
