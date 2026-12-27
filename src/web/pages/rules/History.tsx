import { Link } from 'react-router-dom';
import { ErrorNote, useLoad } from '../collections/util';

interface Run {
  id: string;
  ruleVersion: number;
  sessionId: string;
  status: string;
  result: unknown;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}
interface Version {
  version: number;
  createdAt: string;
  definition: unknown;
}

const when = (at: string | null) => (at ? new Date(at).toLocaleString() : 'not started');

export function RuleHistory({ ruleId }: { ruleId: string }) {
  const runs = useLoad<{ runs: Run[] }>(`/rules/${ruleId}/runs`);
  const versions = useLoad<{ versions: Version[] }>(`/rules/${ruleId}/versions`);
  return (
    <>
      <h2>Run history</h2>
      <button type="button" onClick={runs.reload}>
        Refresh
      </button>
      {runs.error && <ErrorNote error={runs.error} onRetry={runs.reload} />}
      {runs.data?.runs.length === 0 && <p>No runs yet.</p>}
      <ul className="plain-list">
        {runs.data?.runs.map((r) => (
          <li key={r.id}>
            <strong>{r.status}</strong> · v{r.ruleVersion} · {when(r.finishedAt ?? r.startedAt)} · <Link to={`/sessions/${r.sessionId}`}>Session</Link>
            {r.error && <div className="error">{r.error}</div>}
            {r.result !== null && (
              <details>
                <summary>Result</summary>
                <pre>{JSON.stringify(r.result, null, 2)}</pre>
              </details>
            )}
          </li>
        ))}
      </ul>
      <h2>Versions</h2>
      {versions.error && <ErrorNote error={versions.error} onRetry={versions.reload} />}
      <ul className="plain-list">
        {versions.data?.versions.map((v) => (
          <li key={v.version}>
            <details>
              <summary>
                Version {v.version} · {when(v.createdAt)}
              </summary>
              <pre>{JSON.stringify(v.definition, null, 2)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
