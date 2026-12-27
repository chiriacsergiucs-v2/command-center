import type { Collection } from '../../../shared/collections';
import {
  type Condition,
  MAX_CONDITION_DEPTH,
  metadataKeys,
  numberOperators,
  type RuleDefinition,
  type Target,
  textOperators,
  usesAi,
} from '../../../shared/rules';

/** Editable form of a condition: stable ids for React and drag and drop, values kept as typed text. */
export interface Node {
  id: string;
  type: Condition['type'];
  children: Node[];
  target: Target;
  operator: string;
  value: string;
  caseSensitive: boolean;
  prompt: string;
}

let counter = 0;
export const nextId = (): string => `n${++counter}`;

export const leaf = (): Node => ({
  id: nextId(),
  type: 'text',
  children: [],
  target: { kind: 'conversation' },
  operator: 'contains',
  value: '',
  caseSensitive: false,
  prompt: '',
});
export const group = (type: 'and' | 'or' | 'not', children: Node[] = [leaf()]): Node => ({ ...leaf(), type, children });
export const isGroup = (n: Node): boolean => n.type === 'and' || n.type === 'or' || n.type === 'not';

export function toNode(c: Condition): Node {
  if (c.type === 'and' || c.type === 'or') return group(c.type, c.children.map(toNode));
  if (c.type === 'not') return group('not', [toNode(c.child)]);
  const node = { ...leaf(), type: c.type, target: c.target };
  if (c.type === 'semantic') return { ...node, prompt: c.prompt };
  return {
    ...node,
    operator: c.operator,
    value: c.type === 'exists' ? '' : String(c.value),
    caseSensitive: c.type === 'text' && c.caseSensitive === true,
  };
}

export function toCondition(n: Node): Condition {
  if (n.type === 'and' || n.type === 'or') return { type: n.type, children: n.children.map(toCondition) };
  if (n.type === 'not') return { type: 'not', child: toCondition(n.children[0] ?? leaf()) };
  const target = n.target;
  const number = n.value.trim() === '' ? NaN : Number(n.value);
  switch (n.type) {
    case 'semantic':
      return { type: 'semantic', target, prompt: n.prompt };
    case 'exists':
      return { type: 'exists', target, operator: n.operator as 'exists' };
    case 'number':
      return { type: 'number', target, operator: n.operator as 'lt', value: number };
    case 'date':
      return n.operator === 'within_days'
        ? { type: 'date', target, operator: 'within_days', value: number }
        : { type: 'date', target, operator: n.operator as 'before', value: n.value };
    case 'text':
      return { type: 'text', target, operator: n.operator as 'contains', value: n.value, ...(n.caseSensitive ? { caseSensitive: true } : {}) };
  }
}

export const depth = (n: Node): number => (isGroup(n) ? 1 + Math.max(0, ...n.children.map(depth)) : 1);
export const canNest = (level: number, subtree: number): boolean => level - 1 + subtree + 1 <= MAX_CONDITION_DEPTH;

export interface Operator {
  id: string;
  type: Condition['type'];
  operator: string;
  label: string;
}
const make = (type: Condition['type'], operator: string, label: string): Operator => ({ id: `${type}:${operator}`, type, operator, label });
const text = textOperators.map((o) => make('text', o, o === 'regex' ? 'matches regex' : o.replace('_', ' ')));
const numberLabels = { lt: 'less than', lte: 'at most', gt: 'greater than', gte: 'at least', eq: 'equals number' };
const numeric = numberOperators.map((o) => make('number', o, numberLabels[o]));
const dates = [make('date', 'before', 'before date'), make('date', 'after', 'after date'), make('date', 'within_days', 'within the last N days')];
const exists = [make('exists', 'exists', 'exists'), make('exists', 'not_exists', 'does not exist')];
const semantic = [make('semantic', 'semantic', 'AI classification')];

export function operatorsFor(target: Target, collections: Collection[]): Operator[] {
  if (target.kind === 'metadata') {
    if (target.key === 'message_count') return [...numeric, ...exists];
    if (target.key.endsWith('_at')) return [...dates, ...exists];
  }
  if (target.kind === 'field') {
    const type = collections.find((c) => c.slug === target.collection)?.fields.find((f) => f.key === target.field)?.type;
    if (type === 'number' || type === 'money') return [...numeric, ...exists];
    if (type === 'date') return [...dates, ...exists];
    if (type === 'boolean') return [...text.filter((o) => o.operator === 'equals' || o.operator === 'not_equals'), ...exists];
    if (!type) return [...text, ...numeric, ...dates, ...exists, ...semantic];
  }
  return [...text, ...exists, ...semantic];
}

export const targetKinds: [Target['kind'], string][] = [
  ['prompt', 'User prompts'],
  ['response', 'Assistant responses'],
  ['conversation', 'Full conversation'],
  ['metadata', 'Session metadata'],
  ['project', 'Project'],
  ['repository', 'Repository'],
  ['tags', 'Tags'],
  ['field', 'Extracted item field'],
];

export function makeTarget(kind: Target['kind'], collections: Collection[]): Target {
  if (kind === 'metadata') return { kind, key: metadataKeys[0] };
  if (kind === 'field') {
    const first = collections.find((c) => c.fields.length);
    return { kind, collection: first?.slug ?? '', field: first?.fields[0]?.key ?? '' };
  }
  return { kind };
}

export const describeTarget = (t: Target): string =>
  t.kind === 'metadata' ? `metadata ${t.key}` : t.kind === 'field' ? `${t.collection}.${t.field}` : (targetKinds.find(([k]) => k === t.kind)?.[1] ?? t.kind);

const hasSemantic = (c: Condition): boolean =>
  c.type === 'and' || c.type === 'or' ? c.children.some(hasSemantic) : c.type === 'not' ? hasSemantic(c.child) : c.type === 'semantic';
const semanticCount = (c: Condition): number =>
  c.type === 'and' || c.type === 'or'
    ? c.children.reduce((n, x) => n + semanticCount(x), 0)
    : c.type === 'not'
      ? semanticCount(c.child)
      : c.type === 'semantic'
        ? 1
        : 0;

export const needsAi = (r: Pick<RuleDefinition, 'condition' | 'actions'>): boolean => hasSemantic(r.condition) || r.actions.some(usesAi);
export const modelCalls = (r: Pick<RuleDefinition, 'condition' | 'actions'>): number => semanticCount(r.condition) + r.actions.filter(usesAi).length;
