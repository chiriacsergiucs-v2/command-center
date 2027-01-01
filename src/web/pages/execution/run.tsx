import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { dollars } from '../../format';
import { ErrorNote, KeyRequired, useLoad, when } from '../prompts/common';
import type { Detail, Prompt } from '../prompts/types';
import { type Execution, LiveOutput, usd, useTurn } from './shared';

interface AnthropicState {
  configured: boolean;
  defaultModel: string;
  monthlyLimitUsd: number | null;
  tokenCap: number | null;
  spentThisMonthUsd: number;
}
interface Model {
  id: string;
  name: string;
  temperature: boolean;
  effort: boolean;
  adaptiveThinking: boolean;
}

function RunForm({ parent, state, onDone }: { parent: Execution | null; state: AnthropicState; onDone: () => void }) {
  const navigate = useNavigate();
  const prompts = useLoad<{ prompts: Prompt[] }>('/prompts');
  const pipelines = useLoad<{ pipelines: { id: string; name: string; isDefault: boolean }[] }>('/preprocessing/pipelines');
  const models = useLoad<{ models: Model[]; error: string | null }>('/anthropic/models');
  const [promptId, setPromptId] = useState(parent?.promptId ?? '');
  // A re-run starts from the original input of the parent, ready to edit.
  const [useText, setUseText] = useState(parent !== null);
  const [text, setText] = useState(parent?.originalInput ?? '');
  const [values, setValues] = useState<Record<string, string>>({});
  const [model, setModel] = useState(parent?.model ?? state.defaultModel);
  const detail = useLoad<Detail>(promptId ? `/prompts/${promptId}` : '/anthropic');
  const variables = promptId && detail.data?.prompt?.id === promptId ? detail.data.version.variables : [];
  const info = models.data?.models.find((m) => m.id === model);
  // The stream outlives the form (leaving must not cancel the run): only a mounted form may move the user.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const turn = useTurn((execution) => {
    onDone();
    if (mounted.current && execution.status === 'succeeded') void navigate(`/execution/${execution.id}`);
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const pipeline = String(form.get('pipeline'));
    const temperature = String(form.get('temperature') ?? '');
    void turn.start('/executions', {
      ...(promptId ? { promptId } : {}),
      ...(!promptId || useText ? { text } : {}),
      variables: values,
      ...(pipeline === 'default' ? {} : { pipelineId: pipeline === 'none' ? null : pipeline }),
      system: String(form.get('system')) || undefined,
      model,
      maxTokens: Number(form.get('maxTokens')),
      // A model without effort has the select disabled, so the form has no value.
      effort: form.get('effort') ?? undefined,
      thinking: form.get('thinking'),
      ...(temperature && info?.temperature ? { temperature: Number(temperature) } : {}),
      ...(parent ? { parentExecutionId: parent.id } : {}),
    });
  };
  const params = parent?.params;

  return (
    <>
      <form className="ps-form" onSubmit={submit}>
        {parent && (
          <p>
            Re-run with edits of <Link to={`/execution/${parent.id}`}>this execution</Link>.
          </p>
        )}
        <label>
          Prompt
          <select
            value={promptId}
            onChange={(e) => {
              setPromptId(e.target.value);
              setValues({});
              setUseText(false);
            }}
          >
            <option value="">Text typed here</option>
            {prompts.data?.prompts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        {promptId && (
          <label className="ps-check">
            <input type="checkbox" checked={useText} onChange={(e) => setUseText(e.target.checked)} />
            Replace the prompt text for this run
          </label>
        )}
        {(!promptId || useText) && (
          <label>
            Input
            <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} required />
          </label>
        )}
        {!useText &&
          variables.map((v) => (
            <label key={v.name}>
              {v.name}
              {v.description ? ` – ${v.description}` : ''}
              <input
                value={values[v.name] ?? ''}
                placeholder={v.default ?? 'No default'}
                onChange={(e) => {
                  const next = { ...values };
                  if (e.target.value) next[v.name] = e.target.value;
                  else delete next[v.name];
                  setValues(next);
                }}
              />
            </label>
          ))}
        <label>
          System prompt (optional)
          <textarea name="system" rows={2} defaultValue={params?.system ?? ''} />
        </label>
        <label>
          Preprocessing
          <select name="pipeline">
            <option value="default">Default pipeline</option>
            <option value="none">None</option>
            {pipelines.data?.pipelines
              .filter((p) => !p.isDefault)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {!info && <option value={model}>{model}</option>}
            {models.data?.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Max tokens
          <input name="maxTokens" type="number" min={1} max={128000} defaultValue={params?.maxTokens ?? 16000} required />
        </label>
        <label>
          Effort
          <select name="effort" defaultValue={params?.effort ?? 'medium'} disabled={info && !info.effort}>
            {['low', 'medium', 'high', 'xhigh', 'max'].map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </label>
        <label>
          Thinking
          <select name="thinking" defaultValue={params?.thinking ?? 'default'}>
            <option value="default">Model default</option>
            <option value="adaptive">Adaptive</option>
            <option value="summarized">Adaptive, show summary</option>
          </select>
        </label>
        {info?.temperature && (
          <label>
            Temperature (optional)
            <input name="temperature" type="number" min={0} max={1} step={0.1} defaultValue={params?.temperature ?? ''} />
          </label>
        )}
        <p className="ps-muted">
          Spent this month: {dollars(state.spentThisMonthUsd, 2)}
          {state.monthlyLimitUsd === null ? ' (no limit)' : ` of ${dollars(state.monthlyLimitUsd, 2)}`}
          {state.tokenCap !== null && ` · cap ${state.tokenCap} tokens per execution`}
        </p>
        <div>
          <button type="submit" disabled={turn.live.running}>
            {turn.live.running ? 'Running…' : 'Run'}
          </button>
        </div>
        <ErrorNote error={models.data?.error ?? detail.error ?? prompts.error ?? models.error ?? pipelines.error} />
      </form>
      <LiveOutput live={turn.live} onStop={turn.stop} />
      {turn.live.result && (
        <p>
          <Link to={`/execution/${turn.live.result.id}`}>Open this execution</Link>
        </p>
      )}
    </>
  );
}

function History({ tick }: { tick: number }) {
  const [status, setStatus] = useState('');
  const list = useLoad<{ executions: Execution[] }>(`/executions${status ? `?status=${status}` : ''}`);
  const { reload } = list;
  // Reloaded in place after a run, so the table does not blank.
  useEffect(() => {
    if (tick) reload();
  }, [tick, reload]);
  return (
    <section>
      <h2>History</h2>
      <label>
        Status
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          {['succeeded', 'failed', 'cancelled', 'refused', 'running'].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <ErrorNote error={list.error} retry={list.reload} />
      {list.data && !list.data.executions.length && <p>No executions.</p>}
      {!!list.data?.executions.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Prompt</th>
                <th>Model</th>
                <th>Status</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {list.data.executions.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link to={`/execution/${e.id}`}>{when(e.startedAt)}</Link>
                  </td>
                  <td>{e.promptTitle ?? e.originalInput.slice(0, 60)}</td>
                  <td>{e.model}</td>
                  <td>{e.status}</td>
                  <td>{usd(e.costUsdMicros)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function RunPage() {
  const [search] = useSearchParams();
  const rerun = search.get('rerun');
  const state = useLoad<AnthropicState>('/anthropic');
  const parent = useLoad<{ execution?: Execution }>(rerun ? `/executions/${encodeURIComponent(rerun)}` : '/anthropic');
  const [tick, setTick] = useState(0);
  const ready = state.data && (!rerun || parent.data?.execution?.id === rerun);
  return (
    <div className="ps">
      <h1>Execution</h1>
      <ErrorNote
        error={state.error ?? parent.error}
        retry={() => {
          state.reload();
          parent.reload();
        }}
      />
      {!ready && !state.error && !parent.error && <p className="loading">Loading…</p>}
      {state.data && !state.data.configured && (
        <>
          <KeyRequired />
          <p>
            <Link to="/settings">Open Settings</Link>
          </p>
        </>
      )}
      {ready && state.data!.configured && (
        <RunForm key={rerun ?? 'new'} parent={rerun ? parent.data!.execution! : null} state={state.data!} onDone={() => setTick((t) => t + 1)} />
      )}
      <History tick={tick} />
    </div>
  );
}
