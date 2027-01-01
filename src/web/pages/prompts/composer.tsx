import { useEffect, useId, useState } from 'react';
import { evaluateCondition, VARIABLE_NAME, withDefaults } from '../../../shared/compose.js';
import type { Component, ComponentKind, Variable } from '../../../shared/prompts.js';
import { api } from '../../api';
import { useKeepFocus } from '../../discard';
import { AddSelect } from '../collections/util';
import { Confirm, ErrorNote, isStale, newId, SortableList, StaleNote, useAction } from './common';
import { Preview, useLibrary } from './preview';
import type { Version } from './types';

const flatten = (list: Component[]): Component[] => list.flatMap((c) => [c, ...flatten(c.children ?? [])]);

/** Copies a saved group into the composition with new ids, keeping dependencies inside it. */
function copy(list: Component[]): Component[] {
  const ids = new Map(flatten(list).map((c) => [c.id, newId()]));
  const walk = (items: Component[]): Component[] =>
    items.map((c) => ({
      ...c,
      id: ids.get(c.id)!,
      requires: c.requires ? (ids.get(c.requires) ?? c.requires) : c.requires,
      children: c.children && walk(c.children),
    }));
  return walk(list);
}

type Lib = ReturnType<typeof useLibrary>;
interface Shared {
  lib: Lib;
  all: Component[];
  promptId: string;
  scope: Record<string, string>;
}

function describe(c: Component, lib: Lib): string {
  if (c.kind === 'text') return `Text: ${(c.text ?? '').slice(0, 30) || '(empty)'}`;
  if (c.kind === 'snippet') return `Snippet: ${lib.snippets.find((s) => s.id === c.refId)?.title ?? 'missing'}`;
  if (c.kind === 'template') return `Nested prompt: ${lib.prompts.find((p) => p.id === c.refId)?.title ?? 'missing'}`;
  if (c.kind === 'group') return `Group: ${lib.groups.find((g) => g.id === c.refId)?.title ?? `${c.children?.length ?? 0} items`}`;
  return `If ${c.condition || '…'}`;
}

function AddMenu({ onAdd, shared }: { onAdd: (c: Component) => void; shared: Shared }) {
  const { lib, promptId } = shared;
  const add = (kind: ComponentKind, extra: Partial<Component> = {}) => onAdd({ id: newId(), kind, ...extra });
  return (
    <AddSelect
      label="Add component"
      onAdd={(value) => {
        const [kind, ref] = value.split(':') as [string, string?];
        if (kind === 'text') add('text', { text: '' });
        else if (kind === 'conditional') add('conditional', { condition: '', children: [] });
        else if (kind === 'snippet') add('snippet', { refId: ref, params: {} });
        else if (kind === 'template') add('template', { refId: ref });
        else if (ref) add('group', { refId: ref, children: copy(lib.groups.find((g) => g.id === ref)?.components ?? []) });
        else add('group', { children: [] });
      }}
    >
      <option value="">+ Add component…</option>
      <option value="text">Text</option>
      <option value="conditional">Conditional section</option>
      <option value="group">Empty group</option>
      <optgroup label="Snippets">
        {lib.snippets.map((s) => (
          <option key={s.id} value={`snippet:${s.id}`}>
            {s.title}
          </option>
        ))}
      </optgroup>
      <optgroup label="Saved groups">
        {lib.groups.map((g) => (
          <option key={g.id} value={`group:${g.id}`}>
            {g.title}
          </option>
        ))}
      </optgroup>
      <optgroup label="Nested prompts">
        {lib.prompts
          .filter((p) => p.id !== promptId)
          .map((p) => (
            <option key={p.id} value={`template:${p.id}`}>
              {p.title}
            </option>
          ))}
      </optgroup>
    </AddSelect>
  );
}

function SaveGroup({ components, lib }: { components: Component[]; lib: Lib }) {
  const [title, setTitle] = useState('');
  const [saved, setSaved] = useState(false);
  const action = useAction();
  return (
    <div className="toolbar">
      <input
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setSaved(false);
        }}
        placeholder="Group name…"
        aria-label="Group name"
      />
      <button
        type="button"
        disabled={!title.trim() || !components.length || action.busy}
        onClick={() =>
          void action.run(async () => {
            await api('/component-groups', 'POST', { title, components });
            setSaved(true);
            lib.reloadGroups();
          })
        }
      >
        Save as reusable group
      </button>
      <span role="status">{saved ? 'Saved' : ''}</span>
      <ErrorNote error={action.error} />
    </div>
  );
}

function Fields({ component: c, set, shared }: { component: Component; set: (c: Component) => void; shared: Shared }) {
  const { lib, scope } = shared;
  const resultId = useId();
  if (c.kind === 'text') {
    return <textarea aria-label="Component text" rows={4} value={c.text ?? ''} onChange={(e) => set({ ...c, text: e.target.value })} />;
  }
  if (c.kind === 'snippet') {
    const snippet = lib.snippets.find((s) => s.id === c.refId);
    return (
      <>
        {snippet?.parameters.map((p) => (
          <label key={p.name}>
            {p.name}
            <input
              value={c.params?.[p.name] ?? ''}
              placeholder={p.default ?? 'Required'}
              onChange={(e) => set({ ...c, params: { ...c.params, [p.name]: e.target.value } })}
            />
          </label>
        ))}
        {snippet && (
          <details>
            <summary>Snippet text</summary>
            <pre className="ps-text">{snippet.body}</pre>
          </details>
        )}
      </>
    );
  }
  if (c.kind === 'conditional') {
    const result = c.condition ? evaluateCondition(c.condition, scope) : null;
    return (
      <>
        <label>
          Condition
          <input
            value={c.condition ?? ''}
            maxLength={500}
            placeholder="lang == 'ro'"
            aria-invalid={Boolean(result?.error)}
            aria-describedby={resultId}
            onChange={(e) => set({ ...c, condition: e.target.value })}
          />
        </label>
        <p id={resultId} className={result?.error ? 'error' : 'ps-muted'}>
          {!result
            ? 'Enter an expression over your variables.'
            : result.error
              ? result.error
              : result.value
                ? 'With the defaults: section included'
                : 'With the defaults: section skipped'}
          {result && !result.error && result.undefinedVariables.length > 0 && ` (no value: ${result.undefinedVariables.join(', ')})`}
        </p>
      </>
    );
  }
  return null;
}

function ComponentList({ items, onChange, shared }: { items: Component[]; onChange: (items: Component[]) => void; shared: Shared }) {
  const { lib, all } = shared;
  const set = (next: Component) => onChange(items.map((c) => (c.id === next.id ? next : c)));
  return (
    <>
      <SortableList
        items={items}
        onReorder={onChange}
        name={(c) => describe(c, lib)}
        render={(c) => (
          <div className="ps-form">
            <div className="ps-head">
              <strong className="ps-grow">{describe(c, lib)}</strong>
              <button type="button" aria-label={`Remove ${describe(c, lib)}`} onClick={() => onChange(items.filter((x) => x.id !== c.id))}>
                Remove
              </button>
            </div>
            <Fields component={c} set={set} shared={shared} />
            {(c.kind === 'conditional' || c.kind === 'group') && (
              <div className="ps-children">
                <ComponentList items={c.children ?? []} onChange={(children) => set({ ...c, children })} shared={shared} />
                {c.kind === 'group' && <SaveGroup components={c.children ?? []} lib={lib} />}
              </div>
            )}
            <label>
              Requires
              <select value={c.requires ?? ''} onChange={(e) => set({ ...c, requires: e.target.value || null })}>
                <option value="">Nothing</option>
                {all
                  .filter((o) => o.id !== c.id)
                  .map((o, i) => (
                    <option key={o.id} value={o.id}>
                      {i + 1}. {describe(o, lib)}
                    </option>
                  ))}
              </select>
            </label>
            {c.requires && <span className="ps-muted">⛓ Depends on {describe(all.find((o) => o.id === c.requires) ?? c, lib)}</span>}
          </div>
        )}
      />
      <AddMenu shared={shared} onAdd={(c) => onChange([...items, c])} />
    </>
  );
}

export function VariableList({ variables, onChange }: { variables: Variable[]; onChange: (v: Variable[]) => void }) {
  const [name, setName] = useState('');
  const hintId = useId();
  const set = (i: number, patch: Partial<Variable>) => onChange(variables.map((v, j) => (i === j ? { ...v, ...patch } : v)));
  const valid = VARIABLE_NAME.test(name) && !variables.some((v) => v.name === name);
  const add = () => {
    if (!valid) return;
    onChange([...variables, { name }]);
    setName('');
  };
  return (
    <>
      {variables.map((v, i) => (
        <div key={v.name} className="toolbar">
          <code>{v.name}</code>
          <input
            aria-label={`Default of ${v.name}`}
            placeholder="Default…"
            value={v.default ?? ''}
            onChange={(e) => set(i, { default: e.target.value === '' ? undefined : e.target.value })}
          />
          <input
            aria-label={`Description of ${v.name}`}
            placeholder="Description…"
            maxLength={500}
            value={v.description ?? ''}
            onChange={(e) => set(i, { description: e.target.value || undefined })}
          />
          <button type="button" aria-label={`Remove ${v.name}`} onClick={() => onChange(variables.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      <div className="toolbar">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // Inside the snippet form, Enter would save the snippet without this parameter.
            e.preventDefault();
            add();
          }}
          placeholder="New name"
          spellCheck={false}
          aria-label="New name"
          aria-invalid={name !== '' && !valid}
          aria-describedby={name !== '' && !valid ? hintId : undefined}
        />
        <button type="button" disabled={!valid} onClick={add}>
          Add
        </button>
        {name !== '' && !valid && (
          <span id={hintId} className="ps-muted">
            Use a new name of letters, digits and _, not starting with a digit.
          </span>
        )}
      </div>
    </>
  );
}

export function Composer({
  promptId,
  version,
  onSaved,
  onDirty,
}: {
  promptId: string;
  version: Version;
  onSaved: (v: Version) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [components, setComponents] = useState<Component[]>(version.components);
  const [variables, setVariables] = useState<Variable[]>(version.variables);
  const [summary, setSummary] = useState('');
  const [pane, setPane] = useState<'edit' | 'preview'>('edit');
  const lib = useLibrary(components);
  const action = useAction();
  useKeepFocus(action.busy);
  const dirty = JSON.stringify([components, variables]) !== JSON.stringify([version.components, version.variables]);
  // A pending save creates a version, which remounts both tabs: it counts as unsaved work.
  useEffect(() => onDirty(dirty || action.busy), [dirty, action.busy, onDirty]);
  const shared: Shared = { lib, all: flatten(components), promptId, scope: withDefaults({}, variables) };
  const save = (baseVersion = version.version) =>
    void action.run(async () => {
      const result = await api<{ version: Version }>(`/prompts/${promptId}/versions`, 'POST', {
        baseVersion,
        components,
        variables,
        changeSummary: summary || 'Changed composition',
      });
      onSaved(result.version);
    });

  return (
    <div inert={action.busy}>
      <div className="toolbar ps-narrow">
        <button type="button" aria-pressed={pane === 'edit'} onClick={() => setPane('edit')}>
          Components
        </button>
        <button type="button" aria-pressed={pane === 'preview'} onClick={() => setPane('preview')}>
          Preview
        </button>
      </div>
      <ErrorNote error={lib.error} />
      <div className="ps-split">
        <div className={pane === 'edit' ? '' : 'ps-off'}>
          <h2>Components</h2>
          {!components.length && (
            <p>
              This prompt is plain text.{' '}
              <button type="button" onClick={() => setComponents([{ id: newId(), kind: 'text', text: version.body }])}>
                Start composing from its text
              </button>
            </p>
          )}
          <ComponentList items={components} onChange={setComponents} shared={shared} />
          <h3>Variables</h3>
          <VariableList variables={variables} onChange={setVariables} />
          {dirty && (
            <div className="toolbar">
              <input
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                maxLength={500}
                placeholder="Change summary (optional)"
                aria-label="Change summary"
              />
              <button type="button" className="primary" disabled={action.busy} onClick={() => save()}>
                Save new version
              </button>
              <Confirm
                question="Discard composition changes?"
                confirmLabel="Discard"
                onConfirm={() => {
                  setComponents(version.components);
                  setVariables(version.variables);
                  action.clear();
                }}
              >
                Discard
              </Confirm>
            </div>
          )}
          {isStale(action.error) ? <StaleNote promptId={promptId} busy={action.busy} onSave={save} /> : <ErrorNote error={action.error} />}
        </div>
        <div className={pane === 'preview' ? '' : 'ps-off'}>
          <Preview
            components={components.length ? components : [{ id: 'body', kind: 'text', text: version.body }]}
            declared={variables}
            library={lib.library}
          />
        </div>
      </div>
    </div>
  );
}
