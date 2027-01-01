import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Collection, Item } from '../../../shared/collections';
import { ApiError, api } from '../../api';
import { useDiscardGuard, useKeepFocus } from '../../discard';
import { cutNotice } from '../../lists';
import { cleanValue, FieldInput, formatValue } from './FieldInput';
import { ConfirmButton, ErrorNote, errorText, useLoad } from './util';

interface Revision {
  version: number;
  actor: string;
  summary: string;
  createdAt: string;
  snapshot: { title?: string; status?: string | null; data?: Record<string, unknown> };
}
interface Source {
  id: string;
  sessionId: string;
  role: string;
  fieldKey: string | null;
  excerpt: string | null;
  sourceDeleted: number;
  createdAt: string;
}
interface Detail {
  item: Item;
  revisions: Revision[];
  sources: Source[];
}
interface Edits {
  title?: string;
  status?: string;
  data: Record<string, unknown>;
}

const noEdits: Edits = { data: {} };
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Set by a create until the drawer of the new item has mounted. */
let justCreated = '';

/** `itemId` "new" creates an item. */
export function ItemDrawer({
  collection,
  itemId,
  onClose,
  onChanged,
  onOpen,
}: {
  collection: Collection;
  itemId: string;
  onClose: () => void;
  onChanged: () => void;
  onOpen: (id: string) => void;
}) {
  const isNew = itemId === 'new';
  const base = `/collections/${collection.id}`;
  const detail = useLoad<Detail>(isNew ? null : `${base}/items/${encodeURIComponent(itemId)}`);
  const duplicates = useLoad<{ groups: { reason: string; items: Item[] }[] }>(isNew ? null : `${base}/duplicates`);
  const others = useLoad<{ items: Item[]; total: number }>(isNew ? null : `${base}/items?limit=500&sort=title&dir=asc`);
  const [edits, setEdits] = useState<Edits>(noEdits);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Creating remounts the drawer under the new id, so that one announces it, once its status region is there.
  useEffect(() => {
    if (itemId === justCreated) setNotice('Created');
    justCreated = '';
  }, [itemId]);
  const [busy, setBusy] = useState(false);
  useKeepFocus(busy);
  const [mergeId, setMergeId] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const item = detail.data?.item;
  const refresh = useCallback(() => {
    detail.reload();
    duplicates.reload();
    others.reload();
    onChanged();
  }, [detail.reload, duplicates.reload, others.reload, onChanged]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(done);
      refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && !isNew) {
        setError(
          'This item changed while you were editing. The latest version is now loaded; your unsaved edits are still in the form. Check them and save again, or discard them.',
        );
        refresh();
      } else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const title = edits.title ?? item?.title ?? '';
  const status = edits.status ?? item?.status ?? (isNew ? (collection.statuses[0]?.key ?? '') : '');
  const value = (key: string) => (key in edits.data ? edits.data[key] : item?.data[key]);
  const changed = Object.fromEntries(
    collection.fields.flatMap((f) => {
      if (!(f.key in edits.data)) return [];
      const v = cleanValue(f, edits.data[f.key]);
      return same(v, item?.data[f.key]) ? [] : [[f.key, v]];
    }),
  );
  const dirty =
    isNew ||
    Object.keys(changed).length > 0 ||
    (edits.title !== undefined && edits.title !== item?.title) ||
    (edits.status !== undefined && edits.status !== (item?.status ?? ''));

  const unsaved = Object.keys(changed).length > 0 || title !== (item?.title ?? '') || (!isNew && status !== (item?.status ?? ''));
  const discard = useDiscardGuard(unsaved);
  const navigate = useNavigate();
  // Closing through the element returns focus to what opened the drawer.
  const close = () => discard.guard(() => dialog.current?.close());

  function save(event: FormEvent) {
    event.preventDefault();
    if (isNew) {
      const data = Object.fromEntries(Object.entries(changed).filter(([, v]) => v !== null && v !== ''));
      void run(async () => {
        const created = await api<Item>(`${base}/items`, 'POST', { title, data, status: status || null });
        justCreated = created.id;
        onOpen(created.id);
      }, 'Created');
      return;
    }
    if (!item) return;
    void run(async () => {
      await api(`${base}/items/${item.id}`, 'PATCH', {
        version: item.version,
        ...(edits.title !== undefined ? { title } : {}),
        ...(edits.status !== undefined ? { status: status || null } : {}),
        data: changed,
      });
      setEdits(noEdits);
    }, 'Saved');
  }

  const merge = (winner: Item, loserId: string) =>
    run(async () => {
      await api(`${base}/items/${winner.id}/merge`, 'POST', { loserId, version: winner.version });
      setMergeId('');
    }, 'Merged');

  const group = duplicates.data?.groups.find((g) => g.items.some((i) => i.id === itemId));

  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-label={isNew ? 'New item' : title}
      onClose={onClose}
      // Chrome closes on a second Escape whatever onCancel does, so the key itself is stopped.
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !unsaved) return;
        e.preventDefault();
        close();
      }}
      onCancel={(e) => {
        if (!unsaved) return;
        e.preventDefault();
        close();
      }}
    >
      <div className="drawer-head">
        <h2>{isNew ? 'New item' : title || 'Item'}</h2>
        <button type="button" onClick={close}>
          Close
        </button>
      </div>
      {discard.prompt}
      <ErrorNote error={detail.error} onRetry={detail.reload} />
      <ErrorNote error={duplicates.error} onRetry={duplicates.reload} />
      <ErrorNote error={others.error} onRetry={others.reload} />
      {!isNew && !item && !detail.error && <p className="loading">Loading…</p>}
      {item?.mergedIntoId && (
        <p className="ai-notice">
          This item was merged into another.{' '}
          <button type="button" onClick={() => discard.guard(() => onOpen(item.mergedIntoId!))}>
            Open it
          </button>
        </p>
      )}
      {(isNew || item) && (
        <form className="stack" onSubmit={save} inert={busy}>
          <label>
            Title
            <input required maxLength={300} value={title} onChange={(e) => setEdits({ ...edits, title: e.target.value })} />
          </label>
          {collection.statuses.length > 0 && (
            <label>
              Status
              <select value={status} onChange={(e) => setEdits({ ...edits, status: e.target.value })}>
                <option value="">No status</option>
                {collection.statuses.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {collection.fields.map((f) => (
            <FieldInput key={f.key} field={f} value={value(f.key)} onChange={(v) => setEdits((p) => ({ ...p, data: { ...p.data, [f.key]: v } }))} />
          ))}
          <ErrorNote error={error} />
          <p role="status">{notice}</p>
          <div className="toolbar">
            <button type="submit" disabled={busy || !dirty}>
              {isNew ? 'Create item' : 'Save'}
            </button>
            {!isNew && dirty && (
              <ConfirmButton
                label="Discard edits"
                confirmLabel="Confirm discard"
                onConfirm={() => {
                  setEdits(noEdits);
                  setError('');
                }}
              />
            )}
            {item && !item.reviewed && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => api(`${base}/items/${item.id}/review`, 'POST', { version: item.version }), 'Marked reviewed')}
              >
                Mark reviewed
              </button>
            )}
            {item && (
              <ConfirmButton
                label="Delete item"
                confirmLabel="Delete permanently"
                disabled={busy}
                onConfirm={() =>
                  void api(`${base}/items/${item.id}`, 'DELETE').then(
                    () => {
                      onChanged();
                      // Closing the element returns focus to the page; unmounting it would drop focus.
                      dialog.current?.close();
                    },
                    (e) => setError(errorText(e)),
                  )
                }
              />
            )}
          </div>
        </form>
      )}
      {item && detail.data && (
        <>
          <h3>Sources</h3>
          {detail.data.sources.length === 0 ? (
            <p>No source conversations.</p>
          ) : (
            <ul className="plain">
              {detail.data.sources.map((s) => (
                <li key={s.id} className="card">
                  <strong>{s.role}</strong>
                  {s.fieldKey && ` · ${collection.fields.find((f) => f.key === s.fieldKey)?.label ?? s.fieldKey}`}
                  {' · '}
                  {s.sourceDeleted ? (
                    <span>source deleted</span>
                  ) : (
                    <Link
                      to={`/sessions/${s.sessionId}`}
                      onClick={(e) => {
                        // A click that opens a new tab leaves the drawer and its edits in place.
                        if (!unsaved || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        discard.guard(() => void navigate(`/sessions/${s.sessionId}`));
                      }}
                    >
                      Open conversation
                    </Link>
                  )}
                  {s.excerpt && <blockquote>{s.excerpt}</blockquote>}
                  <small>{new Date(s.createdAt).toLocaleString()}</small>
                </li>
              ))}
            </ul>
          )}
          <h3>History</h3>
          <ol className="plain">
            {detail.data.revisions.map((r, i) => {
              const prev = detail.data!.revisions[i + 1]?.snapshot;
              const keys = [...new Set([...Object.keys(r.snapshot.data ?? {}), ...Object.keys(prev?.data ?? {})])];
              const diff = prev
                ? [
                    ['title', prev.title, r.snapshot.title],
                    ['status', prev.status === undefined ? r.snapshot.status : prev.status, r.snapshot.status === undefined ? prev.status : r.snapshot.status],
                    ...keys.map((k) => [k, prev.data?.[k], r.snapshot.data?.[k]]),
                  ].filter(([, a, b]) => !same(a, b))
                : [];
              return (
                <li key={r.version} className="card">
                  <strong>Version {r.version}</strong> — {r.summary}
                  <div>
                    <small>
                      {r.actor} · {new Date(r.createdAt).toLocaleString()}
                    </small>
                  </div>
                  {diff.map(([k, a, b]) => (
                    <div key={String(k)}>
                      {String(k)}: <del>{formatValue(a) || '—'}</del> → <ins>{formatValue(b) || '—'}</ins>
                    </div>
                  ))}
                </li>
              );
            })}
          </ol>
          {!item.mergedIntoId && (
            <>
              <h3>Duplicates and merge</h3>
              <p>Merging keeps one item, moves sources to it and records history.</p>
              {group ? (
                <ul className="plain">
                  {group.items
                    .filter((i) => i.id !== item.id)
                    .map((i) => (
                      <li key={i.id} className="card">
                        <button type="button" className="link" onClick={() => discard.guard(() => onOpen(i.id))}>
                          {i.title}
                        </button>{' '}
                        (likely duplicate by {group.reason === 'key' ? 'dedupe key' : 'similar title'}){' '}
                        <ConfirmButton
                          label="Merge into this item"
                          confirmLabel="Confirm merge"
                          disabled={busy || dirty}
                          onConfirm={() => void merge(item, i.id)}
                        />
                      </li>
                    ))}
                </ul>
              ) : (
                <p>No likely duplicates found.</p>
              )}
              <div className="toolbar">
                <label>
                  Merge another item into this one
                  <select value={mergeId} onChange={(e) => setMergeId(e.target.value)}>
                    <option value="">Choose…</option>
                    {others.data?.items
                      .filter((i) => i.id !== item.id)
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.title}
                        </option>
                      ))}
                  </select>
                </label>
                <ConfirmButton label="Merge" confirmLabel="Confirm merge" disabled={busy || dirty || !mergeId} onConfirm={() => void merge(item, mergeId)} />
              </div>
              {cutNotice(others.data) && <p>{cutNotice(others.data)}</p>}
              {dirty && <p>Save or discard edits before merging.</p>}
            </>
          )}
        </>
      )}
    </dialog>
  );
}
