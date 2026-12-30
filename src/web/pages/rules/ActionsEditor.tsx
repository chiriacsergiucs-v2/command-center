import { type ReactNode, useState } from 'react';
import type { Collection } from '../../../shared/collections';
import { type Action, entityKinds, usesAi } from '../../../shared/rules';
import { nextId } from './model';
import { SortableList } from './Sortable';

export interface ActionDraft {
  id: string;
  action: Action;
}

export const actionLabels: Record<Action['kind'], string> = {
  add_item: 'Add item to collection',
  extract_entities: 'Extract entities',
  update_item: 'Update existing item',
  categorize: 'Categorise',
  summarize: 'Summarise',
  extract_decisions_requirements: 'Extract decisions and requirements',
  unanswered_questions: 'Identify unanswered questions',
  aggregate: 'Aggregate across sessions',
  trigger_rule: 'Trigger another rule',
  execute_prompt: 'Run a saved prompt',
  notify: 'Notify me',
};

export interface Choices {
  collections: Collection[];
  rules: { id: string; name: string }[];
  prompts: { id: string; title: string }[];
}

export function newAction(kind: Action['kind'], choices: Choices): Action {
  const collection = choices.collections[0]?.slug ?? '';
  const mode = 'deterministic' as const;
  switch (kind) {
    case 'add_item':
      return { kind, mode, collection, title: '{{title}}', values: {} };
    case 'update_item':
      return { kind, mode, collection, values: {} };
    case 'extract_entities':
      return { kind, mode, entityKinds: ['other'] };
    case 'categorize':
      return { kind, mode, categories: [] };
    case 'summarize':
    case 'extract_decisions_requirements':
    case 'unanswered_questions':
      return { kind, mode };
    case 'aggregate':
      return { kind, mode, limit: 20 };
    case 'trigger_rule':
      return { kind, ruleId: choices.rules[0]?.id ?? '' };
    case 'execute_prompt':
      return { kind, promptId: choices.prompts[0]?.id ?? '' };
    case 'notify':
      return { kind, title: '{{title}}' };
  }
}

function parseValue(type: string | undefined, raw: string): unknown {
  if (!type || !['number', 'money', 'boolean', 'list', 'multi_select'].includes(type) || raw.includes('{{')) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

const hints: Record<string, string> = {
  money: '{"amount": 10, "currency": "EUR"}',
  boolean: 'true or false',
  number: '10',
  multi_select: '["a","b"]',
  list: '[{…}]',
  date: '{{date}}',
};

function Values({
  values,
  collection,
  onChange,
}: {
  values: Record<string, unknown>;
  collection: Collection | undefined;
  onChange: (v: Record<string, unknown>) => void;
}) {
  // Raw text is kept so half-typed JSON is not reformatted under the cursor.
  const [raw, setRaw] = useState<Record<string, string>>({});
  const unused = collection?.fields.filter((f) => !(f.key in values)) ?? [];
  return (
    <fieldset>
      <legend>Fixed field values</legend>
      <small>Placeholders: {'{{title}} {{project}} {{repo}} {{date}} {{session_ref}} {{first_prompt}} {{last_response}}'}</small>
      {Object.entries(values).map(([key, value]) => {
        const field = collection?.fields.find((f) => f.key === key);
        return (
          <div className="toolbar" key={key}>
            <label className="grow">
              {field?.label ?? `${key} (unknown field)`}
              <input
                value={raw[key] ?? (typeof value === 'string' ? value : JSON.stringify(value))}
                placeholder={hints[field?.type ?? '']}
                onChange={(e) => {
                  setRaw({ ...raw, [key]: e.target.value });
                  onChange({ ...values, [key]: parseValue(field?.type, e.target.value) });
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                const { [key]: _removed, ...kept } = raw;
                setRaw(kept);
                onChange(Object.fromEntries(Object.entries(values).filter(([k]) => k !== key)));
              }}
            >
              Remove {field?.label ?? key}
            </button>
          </div>
        );
      })}
      {unused.length > 0 && (
        <select aria-label="Add field value" value="" onChange={(e) => e.target.value && onChange({ ...values, [e.target.value]: '' })}>
          <option value="">Add a field value…</option>
          {unused.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      )}
    </fieldset>
  );
}

function ActionForm({ action, choices, onChange }: { action: Action; choices: Choices; onChange: (a: Action) => void }) {
  const mode = 'mode' in action && (
    <label>
      Processing
      <select value={action.mode} onChange={(e) => onChange({ ...action, mode: e.target.value as 'ai' })}>
        <option value="deterministic">Deterministic (no model)</option>
        <option value="ai">AI</option>
      </select>
    </label>
  );
  const pick = (label: string, value: string, options: [string, string][], set: (v: string) => void) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        {!options.some(([k]) => k === value) && <option value={value}>{value ? `Missing: ${value}` : 'Choose…'}</option>}
        {options.map(([k, n]) => (
          <option key={k} value={k}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
  let body: ReactNode;
  switch (action.kind) {
    case 'add_item':
    case 'update_item': {
      const collection = choices.collections.find((c) => c.slug === action.collection);
      body = (
        <>
          {pick(
            'Collection',
            action.collection,
            choices.collections.map((c) => [c.slug, c.name]),
            (v) => onChange({ ...action, collection: v, values: {}, status: undefined }),
          )}
          {action.kind === 'add_item' && action.mode === 'deterministic' && (
            <label>
              Item title
              <input maxLength={300} value={action.title} onChange={(e) => onChange({ ...action, title: e.target.value })} />
            </label>
          )}
          {action.kind === 'update_item' && <small>Only updates items already linked to the session (AI mode may also match by duplicate key).</small>}
          <label>
            Set status
            <select value={action.status ?? ''} onChange={(e) => onChange({ ...action, status: e.target.value || undefined })}>
              <option value="">{action.kind === 'add_item' ? 'Default' : 'Leave unchanged'}</option>
              {collection?.statuses.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <Values key={action.collection} values={action.values} collection={collection} onChange={(values) => onChange({ ...action, values })} />
        </>
      );
      break;
    }
    case 'extract_entities':
      body = (
        <>
          <fieldset className="checks">
            <legend>Entity kinds{action.mode === 'ai' ? ' (none means any)' : ' (matches get the first one)'}</legend>
            {entityKinds.map((k) => (
              <label key={k} className="check">
                <input
                  type="checkbox"
                  checked={action.entityKinds.includes(k)}
                  onChange={(e) =>
                    onChange({ ...action, entityKinds: e.target.checked ? [...action.entityKinds, k] : action.entityKinds.filter((x) => x !== k) })
                  }
                />
                {k}
              </label>
            ))}
          </fieldset>
          {action.mode === 'deterministic' && (
            <label>
              Regex pattern (required; first capture group becomes the name)
              <input maxLength={500} value={action.pattern ?? ''} onChange={(e) => onChange({ ...action, pattern: e.target.value || undefined })} />
            </label>
          )}
        </>
      );
      break;
    case 'categorize':
      body = (
        <label>
          Categories (one per line)
          <textarea rows={4} value={action.categories.join('\n')} onChange={(e) => onChange({ ...action, categories: e.target.value.split('\n') })} />
        </label>
      );
      break;
    case 'summarize':
    case 'aggregate':
      body = (
        <>
          {action.kind === 'aggregate' && (
            <label>
              Maximum sessions (2–100)
              <input type="number" min={2} max={100} value={action.limit || ''} onChange={(e) => onChange({ ...action, limit: Number(e.target.value) })} />
            </label>
          )}
          {action.mode === 'ai' && (
            <label>
              Instructions (optional)
              <textarea
                rows={3}
                maxLength={4000}
                value={action.instructions ?? ''}
                onChange={(e) => onChange({ ...action, instructions: e.target.value || undefined })}
              />
            </label>
          )}
        </>
      );
      break;
    case 'trigger_rule':
      body = pick(
        'Rule',
        action.ruleId,
        choices.rules.map((r) => [r.id, r.name]),
        (ruleId) => onChange({ ...action, ruleId }),
      );
      break;
    case 'execute_prompt':
      body = pick(
        'Prompt',
        action.promptId,
        choices.prompts.map((p) => [p.id, p.title]),
        (promptId) => onChange({ ...action, promptId }),
      );
      break;
    case 'notify':
      body = (
        <>
          <label>
            Title
            <input maxLength={300} value={action.title} onChange={(e) => onChange({ ...action, title: e.target.value })} />
          </label>
          <label>
            Body (optional)
            <textarea rows={2} maxLength={2000} value={action.body ?? ''} onChange={(e) => onChange({ ...action, body: e.target.value || undefined })} />
          </label>
        </>
      );
      break;
    default:
      body = null;
  }
  return (
    <div className="stack">
      {mode}
      {body}
    </div>
  );
}

export function ActionsEditor({ actions, choices, onChange }: { actions: ActionDraft[]; choices: Choices; onChange: (a: ActionDraft[]) => void }) {
  return (
    <div className="stack">
      <SortableList items={actions} onChange={onChange} label={(a, i) => `action ${i + 1}, ${actionLabels[a.action.kind]}`}>
        {(draft, index, controls) => (
          <div className="node">
            <div className="node-head">
              {controls}
              <strong>
                {index + 1}. {actionLabels[draft.action.kind]}
              </strong>
              {usesAi(draft.action) && <span className="badge warn">AI</span>}
              <button type="button" onClick={() => onChange(actions.filter((a) => a.id !== draft.id))}>
                Remove action {index + 1}
              </button>
            </div>
            <ActionForm
              action={draft.action}
              choices={choices}
              onChange={(action) => onChange(actions.map((a) => (a.id === draft.id ? { ...a, action } : a)))}
            />
          </div>
        )}
      </SortableList>
      <select
        aria-label="Add action"
        value=""
        disabled={actions.length >= 20}
        onChange={(e) => e.target.value && onChange([...actions, { id: nextId(), action: newAction(e.target.value as Action['kind'], choices) }])}
      >
        <option value="">Add an action…</option>
        {Object.entries(actionLabels).map(([k, n]) => (
          <option key={k} value={k}>
            {n}
          </option>
        ))}
      </select>
    </div>
  );
}
