import { type FormEvent, useState } from 'react';
import { AI_STEP_KINDS, PRE_STEP_KINDS, type PreprocessResult, type PreStepKind } from '../../../shared/prompts.js';
import { api } from '../../api';
import { useDiscardGuard } from '../../discard';
import { pickPipeline } from '../../lists';
import { AddSelect, useMounted } from '../collections/util';
import { Confirm, DiffView, ErrorNote, KeyRequired, label, newId, SortableList, useAction, useLoad } from './common';
import type { Prompt, Snippet } from './types';

type Config = Record<string, unknown>;
interface Step {
  id: string;
  kind: PreStepKind;
  config: Config;
  usesAi: boolean;
}
interface Pipeline {
  id: string;
  name: string;
  enabled: boolean;
  isDefault: boolean;
  steps: Step[];
}
interface Lists {
  snippets: Snippet[];
  collections: { id: string; name: string }[];
}

const toLines = (value: string) =>
  value
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
/** "name=value" per line. */
const toValues = (value: string) =>
  Object.fromEntries(
    value.split('\n').flatMap((line) => {
      const at = line.indexOf('=');
      return at > 0 ? [[line.slice(0, at).trim(), line.slice(at + 1)]] : [];
    }),
  );
const fromValues = (values: unknown) =>
  Object.entries((values ?? {}) as Record<string, string>)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

/** Textarea that keeps what is typed while reporting a parsed value. */
function Parsed({ title, initial, onValue }: { title: string; initial: string; onValue: (text: string) => void }) {
  const [text, setText] = useState(initial);
  return (
    <label>
      {title}
      <textarea
        rows={3}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onValue(e.target.value);
        }}
      />
    </label>
  );
}

function StepFields({ step, set, lists }: { step: Step; set: (config: Config) => void; lists: Lists }) {
  const c = step.config;
  const patch = (p: Config) => set({ ...c, ...p });
  const str = (key: string) => String(c[key] ?? '');
  const lines = (key: string, title: string) => (
    <Parsed title={title} initial={((c[key] as string[] | undefined) ?? []).join('\n')} onValue={(t) => patch({ [key]: toLines(t) })} />
  );
  const number = (key: string, title: string, fallback: number, min: number, max: number) => (
    <label>
      {title}
      <input
        type="number"
        min={min}
        max={max}
        value={String(c[key] ?? fallback)}
        onChange={(e) => patch({ [key]: e.target.value === '' ? undefined : Number(e.target.value) })}
      />
    </label>
  );
  const position = (fallback: string) => (
    <label>
      Position
      <select value={str('position') || fallback} onChange={(e) => patch({ position: e.target.value })}>
        <option value="start">Start</option>
        <option value="end">End</option>
      </select>
    </label>
  );
  const snippet = lists.snippets.find((s) => s.id === c.snippetId);
  switch (step.kind) {
    case 'inject_context':
      return (
        <>
          <label>
            Context text
            <textarea rows={3} value={str('text')} onChange={(e) => patch({ text: e.target.value })} />
          </label>
          {position('start')}
        </>
      );
    case 'apply_snippet':
      return (
        <>
          <label>
            Snippet
            <select value={str('snippetId')} onChange={(e) => patch({ snippetId: e.target.value || undefined, params: {} })}>
              <option value="">Choose a snippet…</option>
              {lists.snippets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
          {snippet && snippet.parameters.length > 0 && (
            <Parsed
              key={snippet.id}
              title={`Parameters, one name=value per line (${snippet.parameters.map((p) => p.name).join(', ')})`}
              initial={fromValues(c.params)}
              onValue={(t) => patch({ params: toValues(t) })}
            />
          )}
          {position('end')}
        </>
      );
    case 'retrieve_sessions':
      return (
        <>
          <label>
            Search query (empty: use the prompt)
            <input value={str('query')} maxLength={500} onChange={(e) => patch({ query: e.target.value || undefined })} />
          </label>
          {number('limit', 'Maximum records', 3, 1, 20)}
          {number('maxChars', 'Characters per record', 600, 100, 4000)}
        </>
      );
    case 'retrieve_collection':
      return (
        <>
          <label>
            Collection
            <select value={str('collectionId')} onChange={(e) => patch({ collectionId: e.target.value || undefined })}>
              <option value="">Choose a collection…</option>
              {lists.collections.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          {number('limit', 'Maximum records', 5, 1, 20)}
          {number('maxChars', 'Characters per record', 600, 100, 4000)}
        </>
      );
    case 'enforce_mandatory':
      return lines('instructions', 'Mandatory instructions, one per line');
    case 'project_rules':
      return lines('rules', 'Project rules, one per line');
    case 'validate_completeness':
      return (
        <>
          {lines('requiredPhrases', 'Required phrases, one per line')}
          {number('minLength', 'Minimum length', 1, 0, 100000)}
        </>
      );
    default:
      return <p className="ps-muted">No settings.</p>;
  }
}

const strip = (p: Pipeline) => ({
  name: p.name,
  enabled: p.enabled,
  isDefault: p.isDefault,
  steps: p.steps.map(({ kind, config, usesAi }) => ({ kind, config, usesAi })),
});

function PipelineEditor({
  initial,
  lists,
  onSaved,
  onDirty,
  justCreated,
}: {
  justCreated: boolean;
  initial: Pipeline | null;
  lists: Lists;
  onSaved: (pipeline: Pipeline | null) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const start = initial ?? { id: '', name: '', enabled: true, isDefault: false, steps: [] };
  const [pipeline, setPipeline] = useState<Pipeline>(start);
  // A first save remounts the editor under the new id: "Saved" still has to show there.
  const [saved, setSaved] = useState(justCreated);
  const mounted = useMounted();
  const action = useAction();
  const change = (patch: Partial<Pipeline>) => {
    const next = { ...pipeline, ...patch };
    setPipeline(next);
    setSaved(false);
    onDirty(JSON.stringify(strip(next)) !== JSON.stringify(strip(start)));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const result = initial
        ? await api<{ pipeline: Pipeline }>(`/preprocessing/pipelines/${initial.id}`, 'PUT', strip(pipeline))
        : await api<{ pipeline: Pipeline }>('/preprocessing/pipelines', 'POST', strip(pipeline));
      setSaved(true);
      onDirty(false);
      onSaved(result.pipeline);
    });
  };
  return (
    <form className="ps-form" onSubmit={submit}>
      <label>
        Name
        <input value={pipeline.name} onChange={(e) => change({ name: e.target.value })} required maxLength={200} />
      </label>
      <label className="ps-check">
        <input type="checkbox" checked={pipeline.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
        Enabled
      </label>
      <label className="ps-check">
        <input type="checkbox" checked={pipeline.isDefault} disabled={initial?.isDefault} onChange={(e) => change({ isDefault: e.target.checked })} />
        Default pipeline
      </label>
      <SortableList
        items={pipeline.steps}
        onReorder={(steps) => change({ steps })}
        name={(s) => label(s.kind)}
        render={(step, i) => {
          const set = (patch: Partial<Step>) => change({ steps: pipeline.steps.map((s) => (s.id === step.id ? { ...s, ...patch } : s)) });
          return (
            <div className="ps-form">
              <div className="ps-head">
                <strong className="ps-grow">
                  {i + 1}. {label(step.kind)} {step.usesAi && <span className="ps-tag">AI</span>}
                </strong>
                <button
                  type="button"
                  aria-label={`Remove ${label(step.kind)}`}
                  onClick={() => change({ steps: pipeline.steps.filter((s) => s.id !== step.id) })}
                >
                  Remove
                </button>
              </div>
              {AI_STEP_KINDS.includes(step.kind) && (
                <label className="ps-check">
                  <input type="checkbox" checked={step.usesAi} onChange={(e) => set({ usesAi: e.target.checked })} />
                  Use AI (needs an API key)
                </label>
              )}
              <StepFields step={step} lists={lists} set={(config) => set({ config })} />
            </div>
          );
        }}
      />
      <AddSelect
        label="Add step"
        onAdd={(kind) => change({ steps: [...pipeline.steps, { id: newId(), kind: kind as PreStepKind, config: {}, usesAi: false }] })}
      >
        <option value="">+ Add step…</option>
        {PRE_STEP_KINDS.map((k) => (
          <option key={k} value={k}>
            {label(k)}
          </option>
        ))}
      </AddSelect>
      <div className="toolbar">
        <button type="submit" disabled={action.busy}>
          Save pipeline
        </button>
        {initial && !initial.isDefault && (
          <Confirm
            question={`Delete “${initial.name}”?`}
            confirmLabel="Delete"
            onConfirm={() =>
              void action.run(async () => {
                await api(`/preprocessing/pipelines/${initial.id}`, 'DELETE');
                onDirty(false);
                onSaved(null);
              })
            }
          >
            Delete
          </Confirm>
        )}
        <span role="status">{mounted && saved ? 'Saved' : ''}</span>
      </div>
      <ErrorNote error={action.error} />
    </form>
  );
}

function Run({ pipelineId, dirty }: { pipelineId: string; dirty: boolean }) {
  const prompts = useLoad<{ prompts: Prompt[] }>('/prompts');
  const [promptId, setPromptId] = useState('');
  const [result, setResult] = useState<PreprocessResult | null>(null);
  const action = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const projectRules = toLines(String(form.get('rules')));
    void action.run(async () => {
      setResult(null);
      setResult(
        await api<PreprocessResult>('/preprocessing/run', 'POST', {
          pipelineId,
          variables: toValues(String(form.get('variables'))),
          ...(projectRules.length ? { projectRules } : {}),
          ...(promptId ? { promptId } : { text: String(form.get('text') ?? '') }),
        }),
      );
    });
  };
  return (
    <section>
      <h2>Run</h2>
      <form className="ps-form" onSubmit={submit}>
        <label>
          Source
          <select value={promptId} onChange={(e) => setPromptId(e.target.value)}>
            <option value="">Text typed here</option>
            {prompts.data?.prompts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        {!promptId && (
          <label>
            Text
            <textarea name="text" rows={5} />
          </label>
        )}
        <label>
          Variables, one name=value per line
          <textarea name="variables" rows={2} />
        </label>
        <label>
          Extra project rules, one per line
          <textarea name="rules" rows={2} />
        </label>
        {dirty && <p className="ps-muted">The run uses the saved pipeline, not your unsaved changes.</p>}
        <div>
          <button type="submit" disabled={action.busy}>
            {action.busy ? 'Running…' : 'Run pipeline'}
          </button>
        </div>
      </form>
      <ErrorNote error={action.error ?? prompts.error} />
      <p className="visually-hidden" role="status">
        {result ? `Run finished: ${result.log.length} steps, ${result.log.filter((s) => s.status === 'failed').length} failed.` : ''}
      </p>
      <div>
        {result && (
          <>
            {result.log.some((s) => s.reason?.includes('API key required')) && <KeyRequired />}
            <div className="ps-columns">
              <section>
                <h3>Original</h3>
                <pre className="ps-text card">{result.original}</pre>
              </section>
              <section>
                <h3>Processed</h3>
                <pre className="ps-text card">{result.processed}</pre>
              </section>
              <section>
                <h3>Steps</h3>
                {!result.log.length && <p>No steps ran (the pipeline is empty).</p>}
                {result.log.map((s, i) => (
                  <details key={s.stepId} className="card">
                    <summary>
                      {i + 1}. {label(s.kind)}
                      {s.ai ? ' (AI)' : ''}: <strong>{s.status}</strong>
                    </summary>
                    {s.reason && <p className={s.status === 'failed' ? 'error' : 'ps-muted'}>{s.reason}</p>}
                    {s.notes.length > 0 && (
                      <ul>
                        {s.notes.map((n, j) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
                          <li key={j}>{n}</li>
                        ))}
                      </ul>
                    )}
                    {s.before === s.after ? <p className="ps-muted">No text change.</p> : <DiffView parts={s.diff} />}
                  </details>
                ))}
              </section>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

export function PreprocessingPage() {
  const list = useLoad<{ pipelines: Pipeline[] }>('/preprocessing/pipelines');
  const snippets = useLoad<{ snippets: Snippet[] }>('/snippets');
  const collections = useLoad<{ collections: { id: string; name: string }[] }>('/collections');
  const [choice, setChoice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [stored, setStored] = useState<Pipeline | null>(null);
  const discard = useDiscardGuard(dirty);
  const choose = (id: string) =>
    discard.guard(() => {
      setStored(null);
      setChoice(id);
      setDirty(false);
    });
  const pipelines = list.data?.pipelines ?? [];
  const selected = pickPipeline(pipelines, choice, stored);
  const options = selected && !pipelines.some((p) => p.id === selected.id) ? [...pipelines, selected] : pipelines;
  return (
    <div className="ps">
      <h1>Preprocessing</h1>
      <ErrorNote error={list.error} retry={list.reload} />
      {!list.data ? (
        !list.error && <p className="loading">Loading…</p>
      ) : (
        <>
          <div className="toolbar">
            <select aria-label="Pipeline" value={choice === 'new' ? 'new' : (selected?.id ?? '')} onChange={(e) => choose(e.target.value)}>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.isDefault ? ' (default)' : ''}
                </option>
              ))}
              {choice === 'new' && <option value="new">New pipeline</option>}
            </select>
            <button type="button" onClick={() => choose('new')}>
              New pipeline
            </button>
          </div>
          {discard.prompt}
          <PipelineEditor
            key={`edit-${selected?.id ?? 'new'}`}
            initial={selected}
            lists={{ snippets: snippets.data?.snippets ?? [], collections: collections.data?.collections ?? [] }}
            onDirty={setDirty}
            justCreated={stored !== null && stored.id === selected?.id}
            onSaved={(pipeline) => {
              setStored(pipeline);
              setChoice(pipeline?.id ?? null);
              list.reload();
            }}
          />
          {selected && <Run key={`run-${selected.id}`} pipelineId={selected.id} dirty={dirty} />}
        </>
      )}
    </div>
  );
}
