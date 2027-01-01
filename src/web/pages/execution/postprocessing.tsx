import { type FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useDiscardGuard } from '../../discard';
import { pickPipeline } from '../../lists';
import { AddSelect, useMounted } from '../collections/util';
import { Confirm, ErrorNote, label, newId, SortableList, useAction, useLoad, when } from '../prompts/common';
import type { Prompt } from '../prompts/types';

const KINDS = [
  'evaluate',
  'extract',
  'update_collections',
  'structured_output',
  'follow_ups',
  'detect_incomplete',
  'summarise',
  'compare_outputs',
  'trigger_prompt',
  'create_record',
] as const;
type Kind = (typeof KINDS)[number];
const ALWAYS_AI: Kind[] = ['evaluate', 'structured_output', 'compare_outputs'];
const OPTIONAL_AI: Kind[] = ['extract', 'update_collections', 'follow_ups', 'detect_incomplete', 'summarise'];

type Config = Record<string, unknown>;
interface Step {
  id: string;
  kind: Kind;
  config: Config;
}
interface Pipeline {
  id: string;
  name: string;
  trigger: string;
  enabled: boolean;
  steps: Step[];
}
interface Lists {
  prompts: Prompt[];
  collections: { slug: string; name: string }[];
}
interface Run {
  id: string;
  sessionId: string;
  sessionRevision: number;
  status: string;
  error: string | null;
  finishedAt: string | null;
}
interface Field {
  key: string;
  type: string;
  description?: string;
}

const DEFAULTS: Record<Kind, Config> = {
  evaluate: { criteria: '' },
  extract: { target: 'decisions', mode: 'deterministic' },
  update_collections: { collection: '', mode: 'ai' },
  structured_output: { instructions: '', fields: [{ key: 'answer', type: 'string' }] },
  follow_ups: { mode: 'deterministic' },
  detect_incomplete: { mode: 'deterministic', requirements: [] },
  summarise: { mode: 'deterministic' },
  compare_outputs: {},
  trigger_prompt: { promptId: '', when: 'always' },
  create_record: { text: '{{title}}' },
};

/** Textarea of lines that keeps what is typed. */
function Lines({ title, initial, onValue }: { title: string; initial: string[]; onValue: (lines: string[]) => void }) {
  const [text, setText] = useState(initial.join('\n'));
  return (
    <label>
      {title}
      <textarea
        rows={3}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onValue(
            e.target.value
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean),
          );
        }}
      />
    </label>
  );
}

function StepFields({ step, set, lists }: { step: Step; set: (config: Config) => void; lists: Lists }) {
  const c = step.config;
  const patch = (p: Config) => set({ ...c, ...p });
  const str = (key: string) => String(c[key] ?? '');
  const area = (key: string, title: string, required = false) => (
    <label>
      {title}
      <textarea rows={3} maxLength={4000} required={required} value={str(key)} onChange={(e) => patch({ [key]: e.target.value || undefined })} />
    </label>
  );
  const select = (key: string, title: string, options: [string, string][]) => (
    <label>
      {title}
      <select value={str(key)} required onChange={(e) => patch({ [key]: e.target.value })}>
        {options.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
  const mode =
    OPTIONAL_AI.includes(step.kind) &&
    select('mode', 'Mode', [
      ['deterministic', 'Deterministic (no model)'],
      ['ai', 'Use AI (needs an API key)'],
    ]);
  switch (step.kind) {
    case 'evaluate':
      return area('criteria', 'Criteria', true);
    case 'extract':
      return (
        <>
          {select('target', 'Extract', [
            ['entities', 'Entities'],
            ['decisions', 'Decisions and requirements'],
            ['questions', 'Unanswered questions'],
          ])}
          {mode}
          {c.target === 'entities' && c.mode !== 'ai' && (
            <label>
              Pattern (regular expression)
              <input required value={str('pattern')} onChange={(e) => patch({ pattern: e.target.value || undefined })} />
            </label>
          )}
        </>
      );
    case 'update_collections':
      return (
        <>
          {select('collection', 'Collection', [['', 'Choose…'], ...lists.collections.map((x): [string, string] => [x.slug, x.name])])}
          {mode}
        </>
      );
    case 'structured_output':
      return (
        <>
          {area('instructions', 'Instructions', true)}
          <Lines
            title="Fields, one per line: name:string|number|boolean"
            initial={(c.fields as Field[]).map((f) => `${f.key}:${f.type}`)}
            onValue={(lines) =>
              patch({
                fields: lines.map((l) => {
                  const [key, type] = l.split(':');
                  return { key: key!.trim(), type: type?.trim() || 'string' };
                }),
              })
            }
          />
        </>
      );
    case 'follow_ups':
      return <>{mode}</>;
    case 'detect_incomplete':
      return (
        <>
          {mode}
          <Lines
            title="Requirements the answers must contain, one per line"
            initial={(c.requirements as string[] | undefined) ?? []}
            onValue={(requirements) => patch({ requirements })}
          />
        </>
      );
    case 'summarise':
      return (
        <>
          {mode}
          {c.mode === 'ai' && area('instructions', 'Instructions (optional)')}
        </>
      );
    case 'compare_outputs':
      return (
        <>
          {area('instructions', 'Instructions (optional)')}
          <p className="ps-muted">Compares a re-run with its parent execution.</p>
        </>
      );
    case 'trigger_prompt':
      return (
        <>
          {select('promptId', 'Prompt', [['', 'Choose…'], ...lists.prompts.map((p): [string, string] => [p.id, p.title])])}
          {select('when', 'When', [
            ['always', 'Always'],
            ['incomplete', 'Only if an earlier step found incomplete requirements'],
          ])}
        </>
      );
    case 'create_record':
      return area('text', 'Record text ({{title}}, {{project}}, {{first_prompt}}, {{last_response}})', true);
  }
}

const strip = (p: Pipeline) => ({ name: p.name, trigger: p.trigger, enabled: p.enabled, steps: p.steps.map(({ kind, config }) => ({ kind, config })) });

const blank: Pipeline = { id: '', name: '', trigger: 'ingest', enabled: true, steps: [] };

function Editor({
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
  const [pipeline, setPipeline] = useState<Pipeline>(initial ?? blank);
  // The server's copy may differ in shape from the edited one, so compare with what was last saved here.
  const [start, setStart] = useState(() => JSON.stringify(initial ?? blank));
  const dirty = JSON.stringify(pipeline) !== start;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  // A first save remounts the editor under the new id: "Saved" still has to show there.
  const [saved, setSaved] = useState(justCreated);
  const mounted = useMounted();
  const action = useAction();
  const change = (patch: Partial<Pipeline>) => {
    setPipeline({ ...pipeline, ...patch });
    setSaved(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const result = await api<{ pipeline: Pipeline }>(
        `/postprocessing/pipelines${initial ? `/${initial.id}` : ''}`,
        initial ? 'PUT' : 'POST',
        strip(pipeline),
      );
      setSaved(true);
      setStart(JSON.stringify(pipeline));
      onSaved(result.pipeline);
    });
  };
  return (
    <form className="ps-form" onSubmit={submit}>
      <label>
        Name
        <input value={pipeline.name} onChange={(e) => change({ name: e.target.value })} required maxLength={200} />
      </label>
      <label>
        Trigger
        <select value={pipeline.trigger} onChange={(e) => change({ trigger: e.target.value })}>
          <option value="ingest">When a session is ingested</option>
          <option value="execution_completed">When an execution completes</option>
          <option value="manual">Manually</option>
        </select>
      </label>
      <label className="ps-check">
        <input type="checkbox" checked={pipeline.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
        Enabled
      </label>
      <SortableList
        items={pipeline.steps}
        onReorder={(steps) => change({ steps })}
        name={(s) => label(s.kind)}
        render={(step, i) => (
          <div className="ps-form">
            <div className="ps-head">
              <strong className="ps-grow">
                {i + 1}. {label(step.kind)} {(ALWAYS_AI.includes(step.kind) || step.config.mode === 'ai') && <span className="ps-tag">AI</span>}
              </strong>
              <button type="button" aria-label={`Remove ${label(step.kind)}`} onClick={() => change({ steps: pipeline.steps.filter((s) => s.id !== step.id) })}>
                Remove
              </button>
            </div>
            <StepFields step={step} lists={lists} set={(config) => change({ steps: pipeline.steps.map((s) => (s.id === step.id ? { ...s, config } : s)) })} />
          </div>
        )}
      />
      <AddSelect
        label="Add step"
        onAdd={(value) => {
          const kind = value as Kind;
          change({ steps: [...pipeline.steps, { id: newId(), kind, config: DEFAULTS[kind] }] });
        }}
      >
        <option value="">+ Add step…</option>
        {KINDS.map((k) => (
          <option key={k} value={k}>
            {label(k)}
          </option>
        ))}
      </AddSelect>
      <div className="toolbar">
        <button type="submit" disabled={action.busy}>
          Save pipeline
        </button>
        {initial && (
          <Confirm
            question={`Delete “${initial.name}”?`}
            confirmLabel="Delete"
            onConfirm={() =>
              void action.run(async () => {
                await api(`/postprocessing/pipelines/${initial.id}`, 'DELETE');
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

function Runs({ pipelineId }: { pipelineId: string }) {
  const list = useLoad<{ runs: Run[] }>(`/postprocessing/pipelines/${pipelineId}/runs`);
  const sessions = useLoad<{ sessions: { id: string; title: string | null; external_id: string }[] }>('/sessions?page_size=100');
  const [sessionId, setSessionId] = useState('');
  const action = useAction();
  return (
    <section>
      <h2>Run history</h2>
      <div className="toolbar">
        <select aria-label="Session" value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
          <option value="">Choose a session…</option>
          {sessions.data?.sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title ?? s.external_id}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={!sessionId || action.busy}
          onClick={() =>
            void action.run(async () => {
              await api(`/postprocessing/pipelines/${pipelineId}/run`, 'POST', { sessionId });
              list.reload();
            })
          }
        >
          Run now
        </button>
        <button type="button" onClick={list.reload}>
          Refresh
        </button>
      </div>
      <ErrorNote error={action.error ?? list.error ?? sessions.error} />
      {list.data && !list.data.runs.length && <p>No runs yet.</p>}
      <ul>
        {list.data?.runs.map((r) => (
          <li key={r.id}>
            <strong>{r.status}</strong> · <Link to={`/sessions/${r.sessionId}`}>session</Link> revision {r.sessionRevision}
            {r.finishedAt && ` · ${when(r.finishedAt)}`}
            {r.error && <span className="ps-muted"> · {r.error}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PostprocessingPage() {
  const list = useLoad<{ pipelines: Pipeline[] }>('/postprocessing/pipelines');
  const prompts = useLoad<{ prompts: Prompt[] }>('/prompts');
  const collections = useLoad<{ collections: Lists['collections'] }>('/collections');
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
      <h1>Postprocessing</h1>
      <p className="ps-muted">Pipelines that process sessions and executions. Results appear under Insights.</p>
      <ErrorNote error={list.error} retry={list.reload} />
      {!list.data ? (
        !list.error && <p className="loading">Loading…</p>
      ) : (
        <>
          <div className="toolbar">
            <select aria-label="Pipeline" value={choice === 'new' || !selected ? 'new' : selected.id} onChange={(e) => choose(e.target.value)}>
              {options.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {!selected && <option value="new">New pipeline</option>}
            </select>
            <button type="button" onClick={() => choose('new')}>
              New pipeline
            </button>
          </div>
          {discard.prompt}
          <Editor
            key={`edit-${selected?.id ?? 'new'}`}
            initial={selected}
            onDirty={setDirty}
            lists={{ prompts: prompts.data?.prompts ?? [], collections: collections.data?.collections ?? [] }}
            justCreated={stored !== null && stored.id === selected?.id}
            onSaved={(pipeline) => {
              setStored(pipeline);
              setChoice(pipeline?.id ?? null);
              list.reload();
            }}
          />
          {selected && <Runs key={`runs-${selected.id}`} pipelineId={selected.id} />}
        </>
      )}
    </div>
  );
}
