import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Published } from '../../../shared/publish';
import { api } from '../../api';
import { useReturnFocus } from '../../discard';
import { plural } from '../../format';
import { Clamp } from '../../ui';
import type { SessionSummary } from './SessionList';
import { ErrorNotice, errorText, formatTime, Skeleton, useLoad } from './shared';

interface Message {
  id: string;
  index: number;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  created_at: string | null;
  model: string | null;
  revision: number;
  earlier_versions: number;
}
interface Detail {
  session: SessionSummary;
  published: Published | null;
  messages: Message[];
  revisions: { revision: number; mode: 'full' | 'patch'; message_count: number; content_hash: string; ingested_at: string }[];
  items: { id: string; title: string; reviewed: number; collection_slug: string; collection_name: string }[];
  rule_runs: {
    id: string;
    rule_id: string;
    rule_name: string;
    rule_version: number;
    session_revision: number;
    run_no: number;
    status: string;
    error: string | null;
    started_at: string | null;
    finished_at: string | null;
  }[];
}

const LONG = 1500;

function EarlierVersions({ sessionId, message }: { sessionId: string; message: Message }) {
  const [versions, setVersions] = useState<{ revision: number; content: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function toggle() {
    if (versions) return setVersions(null);
    setBusy(true);
    setError('');
    try {
      const path = `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(message.id)}/versions`;
      setVersions((await api<{ versions: { revision: number; content: string }[] }>(path)).versions);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div>
        <button type="button" aria-expanded={versions !== null} disabled={busy} onClick={() => void toggle()}>
          {versions ? 'Hide earlier versions' : 'Show earlier versions'}
        </button>
      </div>
      {error && <ErrorNotice message={error} />}
      {versions?.map((v) => (
        <div key={v.revision} className="card">
          <div className="muted">Revision {v.revision}</div>
          <div className="content">{v.content}</div>
        </div>
      ))}
    </div>
  );
}

function MessageItem({ sessionId, message }: { sessionId: string; message: Message }) {
  const [open, setOpen] = useState(false);
  const long = message.content.length > LONG;
  return (
    <li className={`message ${message.role}`}>
      <div className="muted wrap">
        <strong>{message.role}</strong>
        {' · '}#{message.index + 1}
        {message.created_at && ` · ${formatTime(message.created_at)}`}
        {message.model && ` · ${message.model}`}
        {message.earlier_versions > 0 && ` · edited in revision ${message.revision} (${message.earlier_versions} earlier)`}
      </div>
      <div className="content">{long && !open ? `${message.content.slice(0, LONG)}…` : message.content}</div>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show full message'}
        </button>
      )}
      {/* Keyed by revision so a reload after a new push drops the loaded list. */}
      {message.earlier_versions > 0 && <EarlierVersions key={message.revision} sessionId={sessionId} message={message} />}
    </li>
  );
}

function Tags({ id, initial }: { id: string; initial: string[] }) {
  const [tags, setTags] = useState(initial);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // The request replaces the whole set, so the change is applied to the current one, not to what this page loaded.
  async function save(change: (current: string[]) => string[]): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      const { session } = await api<{ session: { tags: string[] } }>(`/sessions/${encodeURIComponent(id)}`);
      const result = await api<{ tags: string[] }>(`/sessions/${encodeURIComponent(id)}/tags`, 'PUT', { tags: change(session.tags) });
      setTags(result.tags);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const tag = draft.trim();
    if (!tag) return;
    if (tags.includes(tag) || (await save((current) => [...new Set([...current, tag])]))) setDraft('');
  }

  return (
    <section className="stack" aria-label="Tags">
      {tags.length === 0 ? (
        <p className="muted">No tags.</p>
      ) : (
        <ul className="chips">
          {tags.map((t) => (
            <li key={t} className="chip">
              {t}
              <button type="button" disabled={busy} aria-label={`Remove tag ${t}`} onClick={() => void save((current) => current.filter((x) => x !== t))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="toolbar" onSubmit={(e) => void add(e)}>
        <label>
          New tag
          <input value={draft} maxLength={60} onChange={(e) => setDraft(e.target.value)} />
        </label>
        <button type="submit" disabled={busy || !draft.trim() || tags.length >= 50} aria-describedby={tags.length >= 50 ? 'tag-limit' : undefined}>
          Add tag
        </button>
      </form>
      {tags.length >= 50 && (
        <p id="tag-limit" className="muted">
          A session holds at most 50 tags. Remove one to add another.
        </p>
      )}
      {error && <ErrorNotice message={error} />}
    </section>
  );
}

function PublishedFields({ published }: { published: Published }) {
  return (
    <section className="card stack wrap" aria-labelledby="published">
      <h2 id="published">Published fields</h2>
      <div className="muted">
        session revision {published.revision} · {formatTime(published.published_at)}
      </div>
      {published.fields.map((f) => (
        <div key={f.key}>
          <strong>{f.label}</strong>
          {Array.isArray(f.value) ? (
            f.value.length === 0 ? (
              <div className="muted">None.</div>
            ) : (
              <ul>
                {f.value.map((entry, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list that may repeat entries
                  <li key={i}>{entry}</li>
                ))}
              </ul>
            )
          ) : (
            <div className="content">{String(f.value)}</div>
          )}
        </div>
      ))}
    </section>
  );
}

/** New numbered runs of every enabled rule, through each rule's reprocess endpoint. */
function RerunRules({ id, onQueued }: { id: string; onQueued: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function rerun() {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const { rules } = await api<{ rules: { id: string; enabled: boolean }[] }>('/rules');
      const enabled = rules.filter((r) => r.enabled);
      for (const rule of enabled) await api(`/rules/${encodeURIComponent(rule.id)}/reprocess`, 'POST', { filter: { sessionIds: [id] } });
      setMessage(enabled.length === 0 ? 'No enabled rules.' : 'Queued. Rules that do not apply to this session are skipped; refresh to see results.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      onQueued();
    }
  }

  return (
    <div className="stack">
      <div className="notice">
        <button type="button" disabled={busy} onClick={() => void rerun()}>
          {busy ? 'Queuing…' : 'Re-run rules'}
        </button>
        <button type="button" onClick={onQueued}>
          Refresh
        </button>
      </div>
      <p role="status" className="muted">
        {message}
      </p>
      {error && <ErrorNotice message={error} />}
    </div>
  );
}

function DeleteSession({ id }: { id: string }) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const trigger = useReturnFocus();
  const cancel = () => {
    setConfirming(false);
    trigger.returnFocus();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api(`/sessions/${encodeURIComponent(id)}`, 'DELETE');
      navigate('/sessions', { replace: true });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  if (!confirming)
    return (
      <div>
        <button type="button" ref={trigger.ref} onClick={() => setConfirming(true)}>
          Delete session…
        </button>
      </div>
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
    <div className="confirm stack" role="group" aria-labelledby="delete-question">
      <p id="delete-question">Delete this session, its messages and revision history? This cannot be undone.</p>
      {error && <ErrorNotice message={error} />}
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
  );
}

export function SessionDetail() {
  const { id = '' } = useParams();
  const { data, error, reload } = useLoad<Detail>(`/sessions/${encodeURIComponent(id)}`);

  return (
    <div className="stack">
      <Link to="/sessions">← All sessions</Link>
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && (
        <>
          <header className="stack wrap">
            <Clamp as="h1" lines={3}>
              {data.session.title ?? data.session.external_id}
            </Clamp>
            <div className="muted">
              {[
                data.session.source,
                data.session.external_id,
                data.session.status,
                data.session.project && `project ${data.session.project}`,
                data.session.repo && `repo ${data.session.repo}`,
                data.session.workspace && `workspace ${data.session.workspace}`,
                data.session.model,
                data.session.client_version && `client ${data.session.client_version}`,
                `revision ${data.session.revision}`,
                `started ${formatTime(data.session.started_at)}`,
                data.session.ended_at && `ended ${formatTime(data.session.ended_at)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </header>
          <Tags key={data.session.id} id={data.session.id} initial={data.session.tags} />
          {data.published && <PublishedFields published={data.published} />}
          <div className="detail">
            <section aria-labelledby="conversation">
              <h2 id="conversation">Conversation</h2>
              {data.messages.length === 0 ? (
                <p className="muted">This session has no messages.</p>
              ) : (
                <ol className="plain-list">
                  {data.messages.map((m) => (
                    <MessageItem key={m.id} sessionId={data.session.id} message={m} />
                  ))}
                </ol>
              )}
            </section>
            <aside className="stack">
              <section aria-labelledby="items">
                <h2 id="items">Extracted items</h2>
                {data.items.length === 0 ? (
                  <p className="muted">No items extracted from this session.</p>
                ) : (
                  <ul className="plain-list">
                    {data.items.map((item) => (
                      <li key={item.id} className="card wrap">
                        <Link to={`/collections/${encodeURIComponent(item.collection_slug)}?item=${encodeURIComponent(item.id)}`}>{item.title}</Link>
                        <div className="muted">
                          {item.collection_name}
                          {!item.reviewed && ' · unreviewed'}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-labelledby="runs">
                <h2 id="runs">Rule runs</h2>
                <RerunRules key={data.session.id} id={data.session.id} onQueued={reload} />
                {data.rule_runs.length === 0 ? (
                  <p className="muted">No rules have run on this session.</p>
                ) : (
                  <ul className="plain-list">
                    {data.rule_runs.map((r) => (
                      <li key={r.id} className="card wrap">
                        <strong>{r.rule_name}</strong> — {r.status}
                        <div className="muted">
                          rule v{r.rule_version} · session revision {r.session_revision} · run {r.run_no} · {formatTime(r.finished_at ?? r.started_at)}
                        </div>
                        {r.error && <div className="error">{r.error}</div>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-labelledby="revisions">
                <h2 id="revisions">Revisions</h2>
                <ul className="plain-list">
                  {data.revisions.map((r) => (
                    <li key={r.revision} className="card wrap">
                      <strong>Revision {r.revision}</strong>
                      <div className="muted">
                        {r.mode} · {plural(r.message_count, 'message')} · {formatTime(r.ingested_at)} ·{' '}
                        <span title={r.content_hash}>{r.content_hash.slice(0, 12)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
              <DeleteSession key={data.session.id} id={data.session.id} />
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
