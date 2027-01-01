import { useState } from 'react';
import type { SessionFilter } from '../../../shared/rules';
import { api } from '../../api';
import { useKeepFocus } from '../../discard';
import { plural } from '../../format';
import { AiNotice, ErrorNote, errorText, useLoad } from '../collections/util';

interface Summary {
  sessions: number;
  rules: number;
  runs: number;
  estimatedModelRuns: number;
  aiAvailable: boolean;
  queued: boolean;
}

/** Dry run first; the run button appears only with counts for the current filter. */
export function ReprocessPanel({ url, disabled }: { url: string; disabled?: boolean }) {
  const options = useLoad<{ sources: string[]; projects: string[]; repos: string[]; tags: string[] }>('/sessions/filters');
  const [values, setValues] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useKeepFocus(busy);
  const set = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setSummary(null);
  };

  async function run(dryRun: boolean) {
    const filter: Record<string, string> = Object.fromEntries(Object.entries(values).filter(([, v]) => v));
    if (filter.from) filter.from = `${filter.from}T00:00:00.000Z`;
    if (filter.to) filter.to = `${filter.to}T23:59:59.999Z`;
    setBusy(true);
    setError('');
    try {
      setSummary(await api<Summary>(url, 'POST', { filter: filter satisfies SessionFilter, dryRun }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const select = (key: string, label: string, list: string[] | undefined) => (
    <label>
      {label}
      <select value={values[key] ?? ''} onChange={(e) => set(key, e.target.value)}>
        <option value="">Any</option>
        {list?.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="stack">
      <div className="toolbar" inert={busy}>
        {select('source', 'Source', options.data?.sources)}
        {select('project', 'Project', options.data?.projects)}
        {select('repo', 'Repository', options.data?.repos)}
        {select('tag', 'Tag', options.data?.tags)}
        {select('status', 'Session status', ['active', 'archived'])}
        <label>
          From
          <input type="date" value={values.from ?? ''} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={values.to ?? ''} onChange={(e) => set('to', e.target.value)} />
        </label>
      </div>
      <ErrorNote error={error || options.error} />
      <button type="button" disabled={busy || disabled} onClick={() => void run(true)}>
        Count matching sessions
      </button>
      <div role="status">
        {summary && (
          <div className="stack">
            <p>
              {plural(summary.sessions, 'session')} × {plural(summary.rules, 'rule')} = {plural(summary.runs, 'run')}; {summary.estimatedModelRuns}{' '}
              {summary.estimatedModelRuns === 1 ? 'needs' : 'need'} a model.
            </p>
            {summary.estimatedModelRuns > 0 && <AiNotice available={summary.aiAvailable} />}
            {summary.queued ? (
              <p>
                <strong>Queued.</strong> Results appear as the jobs finish.
              </p>
            ) : (
              <button type="button" className="primary" disabled={busy || disabled || summary.runs === 0} onClick={() => void run(false)}>
                Reprocess {plural(summary.sessions, 'session')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
