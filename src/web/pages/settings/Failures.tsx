import { useState } from 'react';
import { api } from '../../api';
import { ErrorNotice, Skeleton, errorText, formatTime, useLoad } from '../sessions/shared';

interface Job {
  id: string;
  type: string;
  status: 'failed' | 'dead';
  payload: unknown;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  updated_at: string;
  history: { attempt: number; started_at: string; finished_at: string | null; outcome: string | null; error: string | null }[];
}

export function Failures() {
  const { data, error, reload } = useLoad<{ jobs: Job[] }>('/jobs');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [retryError, setRetryError] = useState('');

  async function retry(job: Job) {
    setBusy(job.id);
    setMessage('');
    setRetryError('');
    try {
      await api(`/jobs/${encodeURIComponent(job.id)}/retry`, 'POST');
      setMessage(`Queued ${job.type} for retry.`);
    } catch (e) {
      setRetryError(errorText(e));
    } finally {
      setBusy('');
      reload();
    }
  }

  return (
    <section className="stack" aria-labelledby="failures-heading">
      <div className="notice">
        <h2 id="failures-heading">Processing failures</h2>
        <button type="button" onClick={reload}>Refresh</button>
      </div>
      <p role="status" className="muted">{message}</p>
      {retryError && <ErrorNotice message={retryError} />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={2} />}
      {data && data.jobs.length === 0 && <p className="muted">No failed jobs.</p>}
      {data && data.jobs.length > 0 && (
        <ul className="plain-list">
          {data.jobs.map((job) => (
            <li key={job.id} className="card wrap stack">
              <div>
                <strong>{job.type}</strong> <span className="chip">{job.status}</span>
                <div className="muted">attempts {job.attempts}/{job.max_attempts} · {formatTime(job.updated_at)}</div>
                {job.last_error && <div className="error">{job.last_error}</div>}
              </div>
              <details>
                <summary>Details</summary>
                <pre className="code">{JSON.stringify(job.payload, null, 2)}</pre>
                <ul>
                  {job.history.map((h, i) => (
                    <li key={i}>Attempt {h.attempt}: {h.outcome ?? 'running'} at {formatTime(h.started_at)}{h.error && ` — ${h.error}`}</li>
                  ))}
                </ul>
              </details>
              <div>
                <button type="button" disabled={busy !== ''} aria-label={`Retry ${job.type} job from ${formatTime(job.updated_at)}`} onClick={() => void retry(job)}>
                  {busy === job.id ? 'Retrying…' : 'Retry'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
