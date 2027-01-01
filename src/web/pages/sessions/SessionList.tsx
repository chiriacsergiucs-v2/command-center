import { type FormEvent, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { useReturnFocus } from '../../discard';
import { plural } from '../../format';
import { Clamp } from '../../ui';
import { ErrorNotice, errorText, formatTime, Skeleton, useLoad } from './shared';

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
type Filters = Record<'sources' | 'projects' | 'repos' | 'workspaces' | 'tags', string[]>;

const PAGE_SIZE = 25;

function BulkBar({ ids, onDone }: { ids: string[]; onDone: (message: string) => void }) {
  const [tag, setTag] = useState('');
  const [confirming, setConfirming] = useState(false);
  const trigger = useReturnFocus();
  const cancel = () => {
    setConfirming(false);
    trigger.returnFocus();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const count = `${ids.length} session${ids.length === 1 ? '' : 's'}`;

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError('');
    try {
      onDone(await action());
      setTag('');
      setConfirming(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function addTag(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const { updated } = await api<{ updated: number }>('/sessions/bulk-tags', 'POST', { ids, tags: [tag.trim()] });
      return `Tagged ${updated}.`;
    });
  }

  const remove = () =>
    run(async () => {
      const { deleted } = await api<{ deleted: number }>('/sessions/bulk-delete', 'POST', { ids });
      return `Deleted ${deleted}.`;
    });

  return (
    // biome-ignore lint/a11y/useSemanticElements: groups several forms and buttons; <fieldset> would add border and sizing styles
    <div className="card stack" role="group" aria-label="Bulk actions">
      <strong>{count} selected</strong>
      <form className="toolbar" onSubmit={addTag}>
        <label>
          Tag
          <input value={tag} maxLength={60} onChange={(e) => setTag(e.target.value)} />
        </label>
        <button type="submit" disabled={busy || !tag.trim()}>
          Add tag
        </button>
        {!confirming && (
          <button type="button" ref={trigger.ref} disabled={busy} onClick={() => setConfirming(true)}>
            Delete…
          </button>
        )}
      </form>
      {confirming && (
        // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
        <div className="confirm stack" role="group" aria-label="Confirm deleting selected sessions">
          <p>Delete {count}, with messages and revision history? This cannot be undone.</p>
          <div className="notice">
            {/* biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation the user just asked for */}
            <button type="button" autoFocus disabled={busy} onClick={cancel}>
              Cancel
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              {busy ? 'Deleting…' : 'Delete permanently'}
            </button>
          </div>
        </div>
      )}
      {error && <ErrorNotice message={error} />}
    </div>
  );
}

export function SessionList() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const query = new URLSearchParams([...params].filter(([key, value]) => key !== 'page' && value !== ''));
  const filtered = query.size > 0;
  // Dates are picked as local days; the server compares instants.
  const from = query.get('from');
  const to = query.get('to');
  // A hand-edited address can hold anything; an invalid date is dropped instead of thrown.
  const instant = (key: string, value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) query.delete(key);
    else query.set(key, date.toISOString());
  };
  if (from) instant('from', `${from}T00:00:00`);
  if (to) instant('to', `${to}T23:59:59.999`);
  query.set('page', String(page));
  query.set('page_size', String(PAGE_SIZE));
  const list = useLoad<ListResponse>(`/sessions?${query}`);
  const filters = useLoad<Filters>('/sessions/filters');
  // Selection belongs to one query, so hidden sessions can never be acted on.
  const listKey = query.toString();
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({ key: listKey, ids: [] });
  const [message, setMessage] = useState('');
  const shown = list.data?.sessions.map((s) => s.id) ?? [];
  const selected = selection.key === listKey ? selection.ids.filter((id) => shown.includes(id)) : [];
  const choose = (ids: string[]) => {
    setSelection({ key: listKey, ids });
    setMessage('');
  };

  // Deleting the last rows of the last page leaves the page number past the end.
  const lastPage = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : page;
  useEffect(() => {
    if (page <= lastPage) return;
    setParams(
      (current) => {
        current.set('page', String(lastPage));
        return current;
      },
      { replace: true },
    );
  }, [page, lastPage, setParams]);

  function bulkDone(text: string) {
    setSelection({ key: listKey, ids: [] });
    setMessage(text);
    list.reload();
    filters.reload();
  }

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
        {values.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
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
      <search>
        <form className="toolbar" onSubmit={search}>
          <label className="grow">
            Search
            <input key={params.get('q') ?? ''} name="q" type="search" maxLength={500} defaultValue={params.get('q') ?? ''} />
          </label>
          <button type="submit">Search</button>
        </form>
      </search>
      {/* biome-ignore lint/a11y/useSemanticElements: a toolbar of filters; <fieldset> would add border and sizing styles */}
      <div className="toolbar" role="group" aria-label="Filters">
        {select('source', 'Source', filters.data?.sources ?? [])}
        {select('project', 'Project', filters.data?.projects ?? [])}
        {select('repo', 'Repository', filters.data?.repos ?? [])}
        {select('workspace', 'Workspace', filters.data?.workspaces ?? [])}
        {select('tag', 'Tag', filters.data?.tags ?? [])}
        {select('status', 'Status', ['active', 'archived'])}
        <label>
          From
          <input type="date" value={params.get('from') ?? ''} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={params.get('to') ?? ''} onChange={(e) => set('to', e.target.value)} />
        </label>
        {filtered && (
          <button type="button" onClick={() => setParams({})}>
            Clear filters
          </button>
        )}
      </div>
      {filters.error && <ErrorNotice message={`Filters unavailable: ${filters.error}`} onRetry={filters.reload} />}
      {list.error && <ErrorNotice message={list.error} onRetry={list.reload} />}
      {!list.data && !list.error && <Skeleton />}
      <p role="status" className="muted">
        {message}
      </p>
      {list.data && list.data.sessions.length === 0 && (
        <div className="card">
          {filtered || list.data.total > 0 ? (
            <>
              <p>No sessions match.</p>
              <button type="button" onClick={() => setParams({})}>
                Show all sessions
              </button>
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
          <label className="check">
            <input type="checkbox" checked={shown.length > 0 && selected.length === shown.length} onChange={(e) => choose(e.target.checked ? shown : [])} />
            Select all on this page
          </label>
          {selected.length > 0 && <BulkBar ids={selected} onDone={bulkDone} />}
          <ul className="plain-list">
            {list.data.sessions.map((s) => (
              <li key={s.id} className="card wrap">
                <div className="check">
                  <input
                    type="checkbox"
                    aria-label={`Select ${s.title ?? s.external_id}`}
                    checked={selected.includes(s.id)}
                    onChange={(e) => choose(e.target.checked ? [...selected, s.id] : selected.filter((x) => x !== s.id))}
                  />
                  <div className="wrap">
                    <Clamp lines={2}>
                      <Link to={s.id}>{s.title ?? s.external_id}</Link>
                    </Clamp>
                  </div>
                </div>
                <div className="muted">
                  {[s.source, s.project, s.repo, s.status, plural(s.message_count, 'message'), formatTime(s.started_at)].filter(Boolean).join(' · ')}
                </div>
                {s.tags.length > 0 && (
                  <ul className="chips" aria-label="Tags">
                    {s.tags.map((t) => (
                      <li key={t} className="chip">
                        {t}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {/* biome-ignore lint/a11y/useSemanticElements: the global nav element styles (sidebar, fixed bottom bar) would break this pager */}
          <div className="pager" role="navigation" aria-label="Pagination">
            <button type="button" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>
              Previous
            </button>
            <span>
              Page {page} of {pages} ({list.data.total} sessions)
            </span>
            <button type="button" disabled={page >= pages} onClick={() => set('page', String(page + 1))}>
              Next
            </button>
          </div>
        </>
      )}
    </div>
  );
}
