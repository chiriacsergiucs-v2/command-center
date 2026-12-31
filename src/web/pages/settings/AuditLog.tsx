import { useState } from 'react';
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
                {g}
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
              <strong>{entry.action}</strong>
              <div className="muted">
                {[
                  formatTime(entry.at),
                  `by ${entry.actor}`,
                  entry.entity_type && `${entry.entity_type} ${entry.entity_id ?? ''}`,
                  entry.detail_json !== '{}' && entry.detail_json,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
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
