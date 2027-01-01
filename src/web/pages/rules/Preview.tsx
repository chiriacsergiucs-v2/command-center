import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Action, RuleDefinition, Trace } from '../../../shared/rules';
import { api } from '../../api';
import { AiNotice, ErrorNote, errorText, useLoad } from '../collections/util';
import { actionLabels } from './ActionsEditor';
import { describeTarget } from './model';

interface Result {
  matched: boolean | null;
  inScope: boolean;
  waiting: string | null;
  trace: Trace;
  plannedActions: (Action & { usesAi: boolean; blocked: string | null })[];
}

const mark = (v: boolean | null) => (v === null ? '? Unknown' : v ? '✓ True' : '✗ False');

function TraceTree({ trace }: { trace: Trace }) {
  return (
    <div className="trace">
      <span className={`verdict ${trace.result === true ? 'yes' : trace.result === false ? 'no' : ''}`}>{mark(trace.result)}</span>{' '}
      {trace.children
        ? trace.type.toUpperCase()
        : `${trace.target ? describeTarget(trace.target) : ''} ${trace.type === 'semantic' ? 'AI classification' : (trace.operator ?? '').replace('_', ' ')}`}
      {trace.children && (
        <ul>
          {trace.children.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
            <li key={i}>
              <TraceTree trace={c} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Preview({ build }: { build: () => RuleDefinition | null }) {
  const [q, setQ] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [result, setResult] = useState<{ sessionId: string; data: Result } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sessions = useLoad<{ sessions: { id: string; title: string | null; started_at: string }[] }>(
    `/sessions?page_size=50${q ? `&q=${encodeURIComponent(q)}` : ''}`,
  );

  async function run() {
    setError('');
    setResult(null);
    const rule = build();
    if (!rule) return setError('Fix the problems listed above before previewing.');
    setBusy(true);
    try {
      setResult({ sessionId, data: await api<Result>('/rules/preview', 'POST', { rule, sessionId }) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <h2>Preview</h2>
      <p>Evaluates the rule as edited against one conversation. Nothing is saved.</p>
      <label>
        Search conversations
        <input
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSessionId('');
          }}
        />
      </label>
      <label>
        Conversation
        <select value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
          <option value="">Choose…</option>
          {sessions.data?.sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {new Date(s.started_at).toLocaleDateString(undefined, { timeZone: 'UTC' })} {s.title ?? s.id}
            </option>
          ))}
        </select>
      </label>
      {sessions.data?.sessions.length === 0 && <p>No conversations found.</p>}
      <ErrorNote error={error || sessions.error} />
      <button type="button" disabled={!sessionId || busy} onClick={() => void run()}>
        {busy ? 'Running…' : 'Run preview'}
      </button>
      <p className="visually-hidden" role="status">
        {result &&
          `Preview ready: ${result.data.matched === null ? 'undecided' : result.data.matched ? 'matches' : 'does not match'}, ${result.data.plannedActions.length} actions would run.`}
      </p>
      <div>
        {result && (
          <div className="stack">
            <p>
              <strong>{result.data.matched === null ? 'Undecided' : result.data.matched ? 'Matches' : 'Does not match'}</strong>
              {!result.data.inScope && ' — but this conversation is outside the rule scope, so it would not run'}
              {' · '}
              <Link to={`/sessions/${result.sessionId}`}>Open conversation</Link>
            </p>
            {result.data.waiting && (
              <>
                <AiNotice available={false} />
                <p>Waiting: {result.data.waiting}</p>
              </>
            )}
            <h3>Trace</h3>
            <TraceTree trace={result.data.trace} />
            <h3>Actions that would run</h3>
            {result.data.plannedActions.length === 0 ? (
              <p>None.</p>
            ) : (
              <ol>
                {result.data.plannedActions.map((a, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
                  <li key={i}>
                    {actionLabels[a.kind]}
                    {a.usesAi && <span className="badge warn">AI</span>}
                    {a.blocked && ` — blocked: ${a.blocked}`}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
