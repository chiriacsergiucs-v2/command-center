import { Link, useNavigate, useParams } from 'react-router-dom';
import type { StepLog } from '../../../shared/prompts.js';
import { api } from '../../api';
import { Confirm, DiffView, ErrorNote, label, useAction, useLoad, when } from '../prompts/common';
import { type Execution, LiveOutput, Outcome, ReplyBox, useTurn } from './shared';

interface Loaded {
  execution: Execution;
  messages: { idx: number; role: 'user' | 'assistant'; content: string }[];
  transformLog: StepLog[];
  children: { id: string; status: string; startedAt: string }[];
}

function View({ data, reload }: { data: Loaded; reload: () => void }) {
  const { execution: e, messages } = data;
  const navigate = useNavigate();
  const action = useAction();
  const turn = useTurn(() => reload());
  const busy = turn.live.running;
  return (
    <>
      <p className="ps-muted">
        {when(e.startedAt)} · {e.model} · effort {e.params.effort} · max {e.params.maxTokens} tokens · cache {e.cacheReadTokens} read / {e.cacheWriteTokens}{' '}
        written
      </p>
      {!busy && <Outcome execution={e} />}
      <div className="toolbar">
        <button type="button" onClick={() => void navigate(`/execution?rerun=${e.id}`)}>
          Re-run with edits
        </button>
        {e.sessionId && <Link to={`/sessions/${e.sessionId}`}>Open as session</Link>}
        {e.promptId && <Link to={`/prompts/${e.promptId}`}>Open prompt</Link>}
        {e.parentExecutionId && <Link to={`/execution/${e.parentExecutionId}`}>Parent execution</Link>}
        {e.status !== 'running' && (
          <Confirm
            question="Delete this execution and its session?"
            confirmLabel="Delete"
            disabled={busy}
            onConfirm={() =>
              void action.run(async () => {
                await api(`/executions/${e.id}`, 'DELETE');
                await navigate('/execution');
              })
            }
          >
            Delete
          </Confirm>
        )}
      </div>
      <ErrorNote error={action.error} />
      <details>
        <summary>Original and processed input</summary>
        {e.params.system && (
          <>
            <h3>System</h3>
            <pre className="ps-text card">{e.params.system}</pre>
          </>
        )}
        <div className="ps-split">
          <section>
            <h3>Original</h3>
            <pre className="ps-text card">{e.originalInput}</pre>
          </section>
          <section>
            <h3>Processed</h3>
            <pre className="ps-text card">{e.processedInput}</pre>
          </section>
        </div>
        {data.transformLog.map((s, i) => (
          <details key={s.stepId} className="card">
            <summary>
              {i + 1}. {label(s.kind)}: {s.status}
            </summary>
            {s.reason && <p className="ps-muted">{s.reason}</p>}
            {s.before !== s.after && <DiffView parts={s.diff} />}
          </details>
        ))}
      </details>
      <h2>Conversation</h2>
      {messages.map((m) => (
        <section key={m.idx} className="card">
          <strong>{m.role}</strong>
          <pre className="ps-text">{m.content}</pre>
        </section>
      ))}
      {e.status === 'running' && !busy && (
        <>
          {e.output && <pre className="ps-text card">{e.output}</pre>}
          <div className="toolbar">
            <button type="button" onClick={reload}>
              Refresh
            </button>
            <button
              type="button"
              onClick={() =>
                void action.run(async () => {
                  await api(`/executions/${e.id}/cancel`, 'POST');
                  reload();
                })
              }
            >
              Stop
            </button>
          </div>
        </>
      )}
      <LiveOutput live={busy || turn.live.error ? turn.live : { ...turn.live, text: '', thinking: '' }} onStop={turn.stop} />
      {e.status !== 'running' && <ReplyBox disabled={busy} onSend={(content) => turn.start(`/executions/${e.id}/messages`, { content })} />}
      {data.children.length > 0 && (
        <>
          <h2>Re-runs</h2>
          <ul>
            {data.children.map((child) => (
              <li key={child.id}>
                <Link to={`/execution/${child.id}`}>{when(child.startedAt)}</Link> · {child.status}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function ExecutionDetail() {
  const { id = '' } = useParams();
  const result = useLoad<Loaded>(`/executions/${encodeURIComponent(id)}`);
  return (
    <div className="ps">
      <p>
        <Link to="/execution">← Execution</Link>
      </p>
      <h1>Execution</h1>
      <ErrorNote error={result.error} retry={result.reload} />
      {result.data?.execution.id === id ? <View key={id} data={result.data} reload={result.reload} /> : !result.error && <p className="loading">Loading…</p>}
    </div>
  );
}
