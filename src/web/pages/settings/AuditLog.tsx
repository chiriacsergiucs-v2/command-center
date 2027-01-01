import { useState } from 'react';
import { readable } from '../../format';
import { ErrorNotice, formatTime, Skeleton, useLoad } from '../sessions/shared';

interface Entry {
  id: string;
  at: string;
  actor: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  detail_json: string;
}

const PAGE = 100;
const GROUPS = [
  'account',
  'anthropic',
  'auth',
  'collection',
  'component_group',
  'dashboard',
  'data',
  'decision',
  'entity',
  'execution',
  'item',
  'job',
  'pipeline',
  'prompt',
  'publish',
  'record',
  'rule',
  'session',
  'snippet',
  'token',
  'view',
];

export function AuditLog() {
  const [group, setGroup] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, error, reload } = useLoad<{ entries: Entry[] }>(`/data/audit?offset=${offset}&action=${group && `${group}.`}`);
  // Names instead of ids. There is one account, so any actor that is neither a token nor the system is its user.
  const auth = useLoad<{ user: { email: string } | null }>('/auth/state');
  const tokens = useLoad<{ tokens: { id: string; label: string }[] }>('/tokens');
  const actor = (id: string) => {
    if (id === 'system') return 'the system';
    if (!id.startsWith('token:')) return auth.data?.user?.email ?? 'you';
    const label = tokens.data?.tokens.find((t) => `token:${t.id}` === id)?.label;
    return label ? `token “${label}”` : 'an ingestion token';
  };

  return (
    <section className="stack" aria-labelledby="audit-heading">
      <h2 id="audit-heading">Audit log</h2>
      <div className="toolbar">
        <label>
          Action type
          <select
            value={group}
            onChange={(e) => {
              setGroup(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All</option>
            {GROUPS.map((g) => (
              <option key={g} value={g}>
                {readable(g)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={reload}>
          Refresh
        </button>
      </div>
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={3} />}
      {data && data.entries.length === 0 && <p className="muted">No entries.</p>}
      {data && data.entries.length > 0 && (
        <ul className="plain-list">
          {data.entries.map((entry) => (
            <li key={entry.id} className="card wrap">
              <strong>{readable(entry.action)}</strong>
              <div className="muted">
                {[formatTime(entry.at), `by ${actor(entry.actor)}`, entry.entity_type && readable(entry.entity_type)].filter(Boolean).join(' · ')}
              </div>
              <details>
                <summary>Details</summary>
                <pre className="code">
                  {[`actor ${entry.actor}`, entry.entity_id && `id ${entry.entity_id}`, entry.detail_json !== '{}' && entry.detail_json]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              </details>
            </li>
          ))}
        </ul>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: the global nav element styles (sidebar, fixed bottom bar) would break this pager */}
      <div className="pager" role="navigation" aria-label="Audit log pages">
        <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
          Newer
        </button>
        <button type="button" disabled={!data || data.entries.length < PAGE} onClick={() => setOffset(offset + PAGE)}>
          Older
        </button>
      </div>
    </section>
  );
}
