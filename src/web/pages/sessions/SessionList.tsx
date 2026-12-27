import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorNotice, Skeleton, formatTime, useLoad } from './shared';

export interface SessionSummary {
  id: string;
  external_id: string;
  source: string;
  title: string | null;
  status: 'active' | 'archived';
  project: string | null;
  repo: string | null;
  workspace: string | null;
  model: string | null;
  client_version: string | null;
  started_at: string;
  ended_at: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  message_count: number;
  tags: string[];
}

interface ListResponse {
  sessions: SessionSummary[];
  total: number;
  page: number;
  page_size: number;
}
type Filters = Record<'sources' | 'projects' | 'repos' | 'tags', string[]>;

const PAGE_SIZE = 25;

export function SessionList() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const query = new URLSearchParams([...params].filter(([key, value]) => key !== 'page' && value !== ''));
  const filtered = query.size > 0;
  query.set('page', String(page));
  query.set('page_size', String(PAGE_SIZE));
  const list = useLoad<ListResponse>(`/sessions?${query}`);
  const filters = useLoad<Filters>('/sessions/filters');

  function set(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next, { replace: key !== 'page' });
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    set('q', String(new FormData(event.currentTarget).get('q') ?? '').trim());
  }

  const select = (key: string, label: string, values: string[]) => (
    <label>
      {label}
      <select value={params.get(key) ?? ''} onChange={(e) => set(key, e.target.value)}>
        <option value="">Any</option>
        {values.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    </label>
  );

  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="stack">
      <div className="notice">
        <h1>Sessions</h1>
        <Link to="import">Import JSON</Link>
      </div>
      <form role="search" className="toolbar" onSubmit={search}>
        <label className="grow">
          Search
          <input key={params.get('q') ?? ''} name="q" type="search" maxLength={500} defaultValue={params.get('q') ?? ''} />
        </label>
        <button type="submit">Search</button>
      </form>
      <div className="toolbar" role="group" aria-label="Filters">
        {select('source', 'Source', filters.data?.sources ?? [])}
        {select('project', 'Project', filters.data?.projects ?? [])}
        {select('repo', 'Repository', filters.data?.repos ?? [])}
        {select('tag', 'Tag', filters.data?.tags ?? [])}
        {select('status', 'Status', ['active', 'archived'])}
        <label>From<input type="date" value={params.get('from') ?? ''} onChange={(e) => set('from', e.target.value)} /></label>
        <label>To<input type="date" value={params.get('to') ?? ''} onChange={(e) => set('to', e.target.value)} /></label>
        {filtered && <button type="button" onClick={() => setParams({})}>Clear filters</button>}
      </div>
      {filters.error && <ErrorNotice message={`Filters unavailable: ${filters.error}`} onRetry={filters.reload} />}
      {list.error && <ErrorNotice message={list.error} onRetry={list.reload} />}
      {!list.data && !list.error && <Skeleton />}
      {list.data && list.data.sessions.length === 0 && (
        <div className="card">
          {filtered || list.data.total > 0 ? (
            <>
              <p>No sessions match.</p>
              <button type="button" onClick={() => setParams({})}>Show all sessions</button>
            </>
          ) : (
            <>
              <p>No sessions yet. Send your first session with an ingestion token.</p>
              <Link to="/settings">Create a token</Link>
            </>
          )}
        </div>
      )}
      {list.data && list.data.sessions.length > 0 && (
        <>
          <ul className="plain-list">
            {list.data.sessions.map((s) => (
              <li key={s.id} className="card wrap">
                <Link to={s.id}>{s.title ?? s.external_id}</Link>
                <div className="muted">
                  {[s.source, s.project, s.repo, s.status, `${s.message_count} messages`, formatTime(s.started_at)].filter(Boolean).join(' · ')}
                </div>
                {s.tags.length > 0 && <ul className="chips" aria-label="Tags">{s.tags.map((t) => <li key={t} className="chip">{t}</li>)}</ul>}
              </li>
            ))}
          </ul>
          <div className="pager" role="navigation" aria-label="Pagination">
            <button type="button" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Previous</button>
            <span>Page {page} of {pages} ({list.data.total} sessions)</span>
            <button type="button" disabled={page >= pages} onClick={() => set('page', String(page + 1))}>Next</button>
          </div>
        </>
      )}
    </div>
  );
}
