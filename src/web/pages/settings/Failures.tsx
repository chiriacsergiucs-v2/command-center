import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { readable } from '../../format';
import { ErrorText } from '../../ui';
import { ErrorNotice, errorText, formatTime, Skeleton, useLoad } from '../sessions/shared';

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

interface IngestEvent {
  id: string;
  at: string;
  outcome: 'rejected' | 'conflict';
  token: string | null;
  source: string | null;
  session_id: string | null;
  session_title: string | null;
  error: string | null;
}

export function RefusedPushes() {
  const { data, error, reload } = useLoad<{ events: IngestEvent[] }>('/sessions/ingest-events');
  return (
    <section className="stack" aria-labelledby="refused-heading">
      <div className="notice">
        <h2 id="refused-heading">Refused pushes</h2>
        <button type="button" onClick={reload}>
          Refresh
        </button>
      </div>
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={2} />}
      {data && data.events.length === 0 && <p className="muted">No rejected or conflicting pushes.</p>}
      {data && data.events.length > 0 && (
        <ul className="plain-list">
          {data.events.map((event) => (
            <li key={event.id} className="card wrap">
              <span className="chip">{event.outcome}</span> <span className="error">{event.error}</span>
              <div className="muted">
                {[event.source, event.token, formatTime(event.at)].filter(Boolean).join(' · ')}
                {event.session_id && (
                  <>
                    {' '}
                    · <Link to={`/sessions/${encodeURIComponent(event.session_id)}`}>{event.session_title ?? 'session'}</Link>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const PER_PAGE = 10;

export function Failures() {
  const { data, error, reload } = useLoad<{ jobs: Job[] }>('/jobs');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [retryError, setRetryError] = useState('');
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil((data?.jobs.length ?? 0) / PER_PAGE));
  // A retried job leaves the list, which can leave the last page behind.
  const shown = Math.min(page, pages - 1);

  async function retry(job: Job) {
    setBusy(job.id);
    setMessage('');
    setRetryError('');
    try {
      await api(`/jobs/${encodeURIComponent(job.id)}/retry`, 'POST');
      setMessage(`Queued ${readable(job.type)} for retry.`);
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
        <button type="button" onClick={reload}>
          Refresh
        </button>
      </div>
      <p role="status" className="muted">
        {message}
      </p>
      {retryError && <ErrorNotice message={retryError} />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={2} />}
      {data && data.jobs.length === 0 && <p className="muted">No failed jobs.</p>}
      {data && data.jobs.length > 0 && (
        <ul className="plain-list">
          {data.jobs.slice(shown * PER_PAGE, (shown + 1) * PER_PAGE).map((job) => (
            <li key={job.id} className="card wrap stack">
              <div>
                <strong>{readable(job.type)}</strong> <span className="chip">{job.status}</span>
                <div className="muted">
                  attempts {job.attempts}/{job.max_attempts} · {formatTime(job.updated_at)}
                </div>
                {job.last_error && <ErrorText text={job.last_error} />}
              </div>
              <details>
                <summary>Details</summary>
                <pre className="code">{JSON.stringify(job.payload, null, 2)}</pre>
                <ul>
                  {job.history.map((h, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: append-only job history
                    <li key={i}>
                      Attempt {h.attempt}: {h.outcome ?? 'running'} at {formatTime(h.started_at)}
                      {h.error && ` — ${h.error}`}
                    </li>
                  ))}
                </ul>
              </details>
              <div>
                <button
                  type="button"
                  disabled={busy !== ''}
                  aria-label={`Retry ${readable(job.type)} job from ${formatTime(job.updated_at)}`}
                  onClick={() => void retry(job)}
                >
                  {busy === job.id ? 'Retrying…' : 'Retry'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        // biome-ignore lint/a11y/useSemanticElements: the global nav element styles (sidebar, fixed bottom bar) would break this pager
        <div className="pager" role="navigation" aria-label="Processing failure pages">
          <button type="button" disabled={shown === 0} onClick={() => setPage(shown - 1)}>
            Previous
          </button>
          <span className="muted">
            Page {shown + 1} of {pages}
          </span>
          <button type="button" disabled={shown === pages - 1} onClick={() => setPage(shown + 1)}>
            Next
          </button>
        </div>
      )}
    </section>
  );
}
