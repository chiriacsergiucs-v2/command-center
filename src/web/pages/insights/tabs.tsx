import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { plural } from '../../format';
import { ConfirmButton } from '../collections/util';
import { ErrorNotice, errorText, useLoad } from '../sessions/shared';
import { type Claim, ClaimCard, Loaded, type Source, SourceLink } from './parts';

interface Entity {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  sessions: number;
  claims: number;
}
interface Named {
  id: string;
  name: string;
  kind: string;
}

/** Runs a write, then reloads; errors are shown, not swallowed. */
function useWrite(reload: () => void) {
  const [error, setError] = useState('');
  const write = (path: string, method: string, body: unknown, done?: () => void) => {
    setError('');
    api(path, method, body).then(
      () => {
        done?.();
        reload();
      },
      (e: unknown) => setError(errorText(e)),
    );
  };
  return { write, notice: error ? <ErrorNotice message={error} /> : null };
}

const focusOnOpen = (node: HTMLElement | null) => node?.focus();

function EntityDetail({ id }: { id: string }) {
  const { data, error } = useLoad<{ entity: { name: string; kind: string }; claims: Claim[] }>(`/insights/entities/${encodeURIComponent(id)}`);
  if (error) return <ErrorNotice message={error} />;
  if (!data) return <p className="loading">Loading…</p>;
  return (
    // Opened from a card further down: focus moves here, which also scrolls it into view.
    <section className="card stack" aria-label={data.entity.name} tabIndex={-1} ref={focusOnOpen}>
      <h2 className="wrap">
        {data.entity.name} <span className="muted">{data.entity.kind}</span>
      </h2>
      {data.claims.length === 0 ? (
        <p className="muted">No claims.</p>
      ) : (
        <ul className="plain-list">
          {data.claims.map((c) => (
            <li key={c.id} className="insight-row">
              <ClaimCard claim={c} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EntityList({
  entities,
  suggestions,
  reload,
}: {
  entities: Entity[];
  suggestions: { winner: Named; loser: Named; reason: string }[];
  reload: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [keep, setKeep] = useState('');
  const [drop, setDrop] = useState('');
  const { write, notice } = useWrite(() => {
    setKeep('');
    setDrop('');
    reload();
  });
  const merge = (winner: string, loser: string) => write(`/insights/entities/${encodeURIComponent(winner)}/merge`, 'POST', { loserId: loser });
  const selected = params.get('entity');
  const name = (e: Entity) => `${e.name} (${e.kind})`;
  if (entities.length === 0) {
    return (
      <p>
        No entities yet. Add an “extract entities” action to a <Link to="/rules">rule</Link>: pattern mode works without an API key.
      </p>
    );
  }
  return (
    <div className="stack">
      {notice}
      {selected && <EntityDetail key={`${selected}:${entities.length}`} id={selected} />}
      {suggestions.length > 0 && (
        <section className="stack" aria-label="Merge suggestions">
          <h2>Merge suggestions</h2>
          <ul className="plain-list">
            {suggestions.map((s) => (
              <li key={`${s.winner.id}:${s.loser.id}`} className="card wrap insight-split">
                <span>
                  Merge <strong>{s.loser.name}</strong> ({s.loser.kind}) into <strong>{s.winner.name}</strong> ({s.winner.kind}) — {s.reason}
                </span>
                <ConfirmButton label="Merge" confirmLabel="Merge (cannot be undone)" onConfirm={() => merge(s.winner.id, s.loser.id)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <details>
        <summary>Merge two entities</summary>
        <form className="toolbar" onSubmit={(e) => e.preventDefault()}>
          <label>
            Keep
            <select required value={keep} onChange={(e) => setKeep(e.target.value)}>
              <option value="">Choose…</option>
              {entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {name(e)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Merge into it
            <select required value={drop} onChange={(e) => setDrop(e.target.value)}>
              <option value="">Choose…</option>
              {entities
                .filter((e) => e.id !== keep)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {name(e)}
                  </option>
                ))}
            </select>
          </label>
          <ConfirmButton label="Merge" confirmLabel="Merge (cannot be undone)" disabled={!keep || !drop} onConfirm={() => merge(keep, drop)} />
        </form>
      </details>
      <ul className="cards insight-list">
        {entities.map((e) => (
          <li key={e.id} className="card wrap">
            <button type="button" className="link" onClick={() => setParams({ tab: 'entities', entity: e.id })}>
              <strong>{e.name}</strong>
            </button>
            <div className="muted">
              {e.kind} · {plural(e.sessions, 'session')} · {plural(e.claims, 'claim')}
            </div>
            {e.aliases.length > 0 && <div className="muted">also: {e.aliases.join(', ')}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export const Entities = () => (
  <Loaded<{ entities: Entity[]; suggestions: { winner: Named; loser: Named; reason: string }[] }> path="/insights/entities">
    {(data, reload) => <EntityList {...data} reload={reload} />}
  </Loaded>
);

export function Trends() {
  const [of, setOf] = useState('entities');
  const [bucket, setBucket] = useState('month');
  return (
    <div className="stack">
      <div className="toolbar">
        <label>
          Count
          <select value={of} onChange={(e) => setOf(e.target.value)}>
            <option value="entities">Entities</option>
            <option value="topics">Tags and categories</option>
          </select>
        </label>
        <label>
          Per
          <select value={bucket} onChange={(e) => setBucket(e.target.value)}>
            {['day', 'week', 'month'].map((b) => (
              <option key={b}>{b}</option>
            ))}
          </select>
        </label>
      </div>
      <Loaded<{ periods: string[]; series: { id: string; label: string; href: string; counts: number[]; total: number }[] }>
        path={`/insights/trends?of=${of}&bucket=${bucket}`}
      >
        {({ periods, series }) => {
          if (series.length === 0) return <p className="muted">No {of === 'entities' ? 'entities' : 'tags or categories'} recorded on any session yet.</p>;
          const max = Math.max(...series.flatMap((s) => s.counts));
          return (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable area must be focusable so keyboard users can scroll it
            <section className="scroll" tabIndex={0} aria-label="Sessions per period">
              <table>
                <caption className="muted">
                  Sessions per {bucket}, latest {periods.length} with data
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    {periods.map((p) => (
                      <th scope="col" key={p}>
                        {p}
                      </th>
                    ))}
                    <th scope="col">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {series.map((s) => (
                    <tr key={s.id}>
                      <th scope="row">
                        <Link to={s.href}>{s.label}</Link>
                      </th>
                      {s.counts.map((n, i) => (
                        <td key={periods[i]}>
                          {n}
                          <span className="insight-bar" aria-hidden="true" style={{ width: `${(n / max) * 100}%` }} />
                        </td>
                      ))}
                      <td>{s.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          );
        }}
      </Loaded>
    </div>
  );
}

export const Contradictions = () => (
  <Loaded<{
    contradictions: { id: string; a: Claim; b: Claim }[];
    changed: { id: string; item: string; field: string | null; href: string; source: Source }[];
  }> path="/insights/contradictions">
    {({ contradictions, changed }) => (
      <div className="stack">
        {contradictions.length === 0 && changed.length === 0 && (
          <p className="muted">
            No contradictions. They appear when different sessions record different values for the same subject and predicate; extracting such claims needs
            AI-mode rules.
          </p>
        )}
        <ul className="plain-list">
          {contradictions.map((c) => (
            <li key={c.id} className="card insight-pair">
              <ClaimCard claim={c.a} />
              <ClaimCard claim={c.b} />
            </li>
          ))}
        </ul>
        {changed.length > 0 && (
          <>
            <h2>Collection values changed by a later session</h2>
            <ul className="plain-list">
              {changed.map((c) => (
                <li key={c.id} className="card wrap">
                  <Link to={c.href}>{c.item}</Link>
                  {c.field && ` — ${c.field}`}
                  <SourceLink source={c.source} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    )}
  </Loaded>
);

interface Ref {
  id: string;
  title: string;
}
const Sessions = ({ list }: { list: Ref[] }) => (
  <ul>
    {list.map((s) => (
      <li key={s.id} className="wrap">
        <Link to={`/sessions/${s.id}`}>{s.title}</Link>
      </li>
    ))}
  </ul>
);

export const Repeated = () => (
  <Loaded<{
    topics: { label: string; type: string; sessions: Ref[] }[];
    related: { id: string; sessions: Ref[]; reasons: string[] }[];
  }> path="/insights/repeated">
    {({ topics, related }) => (
      <div className="stack">
        <h2>Repeated topics</h2>
        {topics.length === 0 ? (
          <p className="muted">No entity, tag or category appears in more than one session.</p>
        ) : (
          <ul className="plain-list">
            {topics.map((t) => (
              <li key={`${t.type}:${t.label}`} className="card">
                <details>
                  <summary className="wrap">
                    <strong>{t.label}</strong>{' '}
                    <span className="muted">
                      {t.type} · {t.sessions.length} sessions
                    </span>
                  </summary>
                  <Sessions list={t.sessions} />
                </details>
              </li>
            ))}
          </ul>
        )}
        <h2>Related conversations</h2>
        {related.length === 0 ? (
          <p className="muted">No related sessions found.</p>
        ) : (
          <ul className="plain-list">
            {related.map((r) => (
              <li key={r.id} className="card wrap">
                <Sessions list={r.sessions} />
                <div className="muted">Shared: {r.reasons.join(' · ')}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    )}
  </Loaded>
);

interface Stored {
  id: string;
  kind: string;
  body: string;
  status: string;
  source: Source;
}

function RecordList({ records, reload, actions }: { records: Stored[]; reload: () => void; actions: boolean }) {
  const { write, notice } = useWrite(reload);
  return (
    <div className="stack">
      {notice}
      <ul className="plain-list">
        {records.map((r) => (
          <li key={r.id} className="card stack">
            <div className="muted">
              {r.kind.replace(/_/g, ' ')}
              {r.status !== 'open' && ` · ${r.status}`}
            </div>
            <div className="content">{r.body}</div>
            <SourceLink source={r.source} />
            {actions && (
              <div className="toolbar">
                <ConfirmButton
                  label="Mark resolved"
                  confirmLabel="Resolve and remove from this list"
                  onConfirm={() => write(`/insights/records/${r.id}`, 'PATCH', { status: 'resolved' })}
                />
                <ConfirmButton
                  label="Dismiss"
                  confirmLabel="Dismiss and remove from this list"
                  onConfirm={() => write(`/insights/records/${r.id}`, 'PATCH', { status: 'dismissed' })}
                />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export const Unresolved = () => (
  <Loaded<{ records: Stored[] }> path="/insights/unresolved">
    {({ records }, reload) =>
      records.length === 0 ? (
        <p className="muted">
          No open questions recorded. Add an “unanswered questions” action to a <Link to="/rules">rule</Link>.
        </p>
      ) : (
        <RecordList records={records} reload={reload} actions />
      )
    }
  </Loaded>
);

export const Records = () => (
  <Loaded<{ records: Stored[] }> path="/insights/records">
    {({ records }, reload) =>
      records.length === 0 ? (
        <p className="muted">
          No summaries, categories, requirements or aggregates yet. <Link to="/rules">Rule</Link> actions create them.
        </p>
      ) : (
        <RecordList records={records} reload={reload} actions={false} />
      )
    }
  </Loaded>
);

interface Decision {
  id: string;
  summary: string;
  status: string;
  source: Source;
}

/** The status is written by the button, so that arrowing through the options writes nothing. */
function DecisionRow({ decision, onSave }: { decision: Decision; onSave: (status: string) => void }) {
  const [status, setStatus] = useState(decision.status);
  const summary = useId();
  return (
    <li className="card stack">
      <div className="content" id={summary}>
        {decision.summary}
      </div>
      <SourceLink source={decision.source} />
      <div className="toolbar">
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            {['open', 'decided', 'reversed'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <button type="button" aria-describedby={summary} onClick={() => status !== decision.status && onSave(status)}>
          Save status
        </button>
      </div>
    </li>
  );
}

function DecisionList({ decisions, reload }: { decisions: Decision[]; reload: () => void }) {
  const { write, notice } = useWrite(reload);
  const [saved, setSaved] = useState('');
  if (decisions.length === 0)
    return (
      <p className="muted">
        No decisions recorded. Add an “extract decisions” action to a <Link to="/rules">rule</Link>.
      </p>
    );
  return (
    <div className="stack">
      {notice}
      <p role="status" className="muted">
        {saved}
      </p>
      <ul className="plain-list">
        {decisions.map((d) => (
          <DecisionRow
            key={d.id}
            decision={d}
            onSave={(status) => {
              setSaved('');
              write(`/insights/decisions/${d.id}`, 'PATCH', { status }, () => setSaved('Status saved.'));
            }}
          />
        ))}
      </ul>
    </div>
  );
}

export const Decisions = () => (
  <Loaded<{ decisions: Decision[] }> path="/insights/decisions">{({ decisions }, reload) => <DecisionList decisions={decisions} reload={reload} />}</Loaded>
);

export const Gaps = () => (
  <Loaded<{ gaps: { id: string; scope: string; title: string; description: string; href: string }[] }> path="/insights/gaps">
    {({ gaps }) =>
      gaps.length === 0 ? (
        <p className="muted">No knowledge gaps found.</p>
      ) : (
        <ul className="plain-list">
          {gaps.map((g) => (
            <li key={g.id} className="card wrap">
              <Link to={g.href}>{g.title}</Link> <span className="muted">{g.scope}</span>
              <div>{g.description}</div>
            </li>
          ))}
        </ul>
      )
    }
  </Loaded>
);
