import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { useKeepFocus } from '../../discard';
import { lifted, sortAnnouncements } from '../../dnd';
import { dollars, shortError } from '../../format';
import type { Page } from '../../pages';
import { AddSelect, ConfirmButton, move } from '../collections/util';
import { ErrorNotice, errorText, formatTime, Skeleton, useLoad } from '../sessions/shared';
import './dashboard.css';

const titles = {
  collection_summary: 'Collection summary',
  new_items: 'New and unreviewed',
  recent_activity: 'Recent activity',
  recent_sessions: 'Recently ingested sessions',
  failures: 'Processing failures',
  pending_reviews: 'Pending reviews',
  saved_prompts: 'Saved prompts',
  executions: 'Execution history',
  api_usage: 'API usage',
  insights: 'Actionable insights',
  notifications: 'Notifications',
} as const;
type Kind = keyof typeof titles;

interface Config {
  rows?: number;
  collectionId?: string;
  status?: string;
  favouritesOnly?: boolean;
}
interface Entry {
  id: string;
  title: string;
  href: string;
  detail?: string;
  at?: string | null;
  review?: { collectionId: string; itemId: string; version: number };
  retryJobId?: string;
  notificationId?: string;
}
interface Data {
  entries: Entry[];
  fullHref: string;
  empty: string;
  total?: number;
  meter?: { spentUsd: number; capUsd: number | null; inputTokens: number; outputTokens: number };
}
interface Widget {
  id: string;
  kind: Kind;
  config: Config;
  w: number;
  h: number;
  data?: Data;
}
interface View {
  widgets: Widget[];
  collections: { id: string; name: string }[];
}

const WIDTHS = [3, 4, 6, 8, 12];
const filtersCollection: Kind[] = ['collection_summary', 'new_items', 'pending_reviews'];

function Settings({ widget, collections, onChange }: { widget: Widget; collections: View['collections']; onChange: (c: Config) => void }) {
  const set = (patch: Config) => onChange({ ...widget.config, ...patch });
  return (
    <details>
      <summary>Configure</summary>
      <div className="toolbar">
        {widget.kind !== 'collection_summary' && (
          <label>
            Rows
            <select value={widget.config.rows ?? 5} onChange={(e) => set({ rows: Number(e.target.value) })}>
              {[3, 5, 10, 20, 50].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
        {filtersCollection.includes(widget.kind) && (
          <label>
            Collection
            <select value={widget.config.collectionId ?? ''} onChange={(e) => set({ collectionId: e.target.value || undefined })}>
              <option value="">All collections</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {widget.kind === 'executions' && (
          <label>
            Status
            <select value={widget.config.status ?? ''} onChange={(e) => set({ status: e.target.value || undefined })}>
              <option value="">Any</option>
              {['running', 'succeeded', 'failed', 'cancelled', 'refused'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        )}
        {widget.kind === 'saved_prompts' && (
          <label className="dash-check">
            <input type="checkbox" checked={widget.config.favouritesOnly ?? false} onChange={(e) => set({ favouritesOnly: e.target.checked })} />
            Favourites only
          </label>
        )}
      </div>
    </details>
  );
}

function Body({ data, act }: { data: Data; act: (path: string, body?: unknown) => void }) {
  const meter = data.meter;
  return (
    <>
      {meter && (
        <div className="dash-meter">
          <div className="dash-figure">{dollars(meter.spentUsd, 2)}</div>
          <div className="muted">
            this month{meter.capUsd === null ? ' · no cap set' : ` of ${dollars(meter.capUsd, 2)} cap`} · {meter.inputTokens.toLocaleString()} in /{' '}
            {meter.outputTokens.toLocaleString()} out tokens
          </div>
          {meter.capUsd !== null && meter.capUsd > 0 && (
            <meter aria-label="Month to date spend against cap" min={0} max={meter.capUsd} value={Math.min(meter.spentUsd, meter.capUsd)} />
          )}
          {meter.capUsd !== null && meter.spentUsd >= meter.capUsd && <div className="error">⚠ Monthly cap reached</div>}
        </div>
      )}
      {data.entries.length === 0 ? (
        <p className="muted">{data.empty}</p>
      ) : (
        <ul className="plain-list">
          {data.entries.map((e) => (
            <li key={e.id} className="dash-entry">
              <div className="wrap">
                <Link to={e.href}>{e.title}</Link>
                <div className="muted">{[e.detail && shortError(e.detail).short, e.at && formatTime(e.at)].filter(Boolean).join(' · ')}</div>
              </div>
              {e.review && (
                <button
                  type="button"
                  aria-label={`Mark ${e.title} reviewed`}
                  onClick={() => act(`/collections/${e.review!.collectionId}/items/${e.review!.itemId}/review`, { version: e.review!.version })}
                >
                  Mark reviewed
                </button>
              )}
              {e.notificationId && (
                <button type="button" aria-label={`Mark ${e.title} read`} onClick={() => act(`/notifications/${e.notificationId}/read`)}>
                  Mark read
                </button>
              )}
              {e.retryJobId && (
                <button type="button" aria-label={`Retry ${e.title}`} onClick={() => act(`/jobs/${encodeURIComponent(e.retryJobId!)}/retry`)}>
                  Retry
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.total !== undefined && data.total > data.entries.length && (
        <p className="muted">
          {data.entries.length} of {data.total} shown
        </p>
      )}
    </>
  );
}

interface CardProps {
  widget: Widget;
  index: number;
  count: number;
  editing: boolean;
  collections: View['collections'];
  act: (path: string, body?: unknown) => void;
  change: (patch: Partial<Widget>) => void;
  move: (to: number) => void;
  remove: () => void;
}

function Card({ widget, index, count, editing, collections, act, change, move, remove }: CardProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: widget.id });
  const name = titles[widget.kind];
  const style = {
    '--w': widget.w,
    '--h': widget.h,
    transform: CSS.Translate.toString(transform),
    transition,
    ...lifted(isDragging),
  } as CSSProperties;
  const wider = WIDTHS.find((w) => w > widget.w);
  const narrower = WIDTHS.findLast((w) => w < widget.w);
  return (
    <section ref={setNodeRef} style={style} className="card dash-widget" aria-label={name}>
      <div className="dash-head">
        {editing && (
          <button
            type="button"
            className="dash-handle"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${name}: press space, then arrow keys`}
          >
            ⠿
          </button>
        )}
        <h2>{name}</h2>
        {widget.data && widget.kind !== 'notifications' && (
          <Link to={widget.data.fullHref} aria-label={`Open full view: ${name}`}>
            Open
          </Link>
        )}
      </div>
      {editing && (
        <div className="stack">
          <div className="dash-controls">
            <button type="button" disabled={index === 0} onClick={() => move(index - 1)} aria-label={`Move ${name} earlier`}>
              ↑
            </button>
            <button type="button" disabled={index === count - 1} onClick={() => move(index + 1)} aria-label={`Move ${name} later`}>
              ↓
            </button>
            <button
              type="button"
              className="dash-wide"
              disabled={narrower === undefined}
              onClick={() => change({ w: narrower })}
              aria-label={`Make ${name} narrower`}
            >
              Narrower
            </button>
            <button type="button" className="dash-wide" disabled={wider === undefined} onClick={() => change({ w: wider })} aria-label={`Make ${name} wider`}>
              Wider
            </button>
            <button type="button" disabled={widget.h <= 1} onClick={() => change({ h: widget.h - 1 })} aria-label={`Make ${name} shorter`}>
              Shorter
            </button>
            <button type="button" disabled={widget.h >= 4} onClick={() => change({ h: widget.h + 1 })} aria-label={`Make ${name} taller`}>
              Taller
            </button>
            <ConfirmButton label="Remove" name={`Remove ${name}`} confirmLabel={`Remove ${name}`} onConfirm={remove} />
          </div>
          <Settings widget={widget} collections={collections} onChange={(config) => change({ config })} />
        </div>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a named scroll area, not a set of form fields, so a fieldset does not fit */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable area must be focusable so keyboard users can scroll it */}
      <div className="dash-body" tabIndex={0} role="group" aria-label={`${name} entries`}>
        {widget.data ? <Body data={widget.data} act={act} /> : <Skeleton rows={2} />}
      </div>
    </section>
  );
}

function Dashboard() {
  const loaded = useLoad<View>('/dashboard');
  const [view, setView] = useState<View | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useKeepFocus(busy);
  useEffect(() => {
    if (loaded.data) setView(loaded.data);
  }, [loaded.data]);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, scrollBehavior: 'auto' }));

  // One request at a time, in order, so an older layout response cannot overwrite a newer change.
  const queue = useRef(Promise.resolve());
  const latest = useRef(0);
  const run = (request: () => Promise<View | undefined>) => {
    const turn = ++latest.current;
    queue.current = queue.current.then(() => perform(request, turn));
    return queue.current;
  };

  async function perform(request: () => Promise<View | undefined>, turn: number) {
    setBusy(true);
    setError('');
    try {
      const next = await request();
      // With a newer change queued, this response is already out of date.
      if (next && turn === latest.current) setView(next);
      else if (next) return;
      else loaded.reload();
    } catch (e) {
      setError(errorText(e));
      loaded.reload();
    } finally {
      setBusy(false);
    }
  }
  const act = (path: string, body?: unknown) =>
    void run(async () => {
      await api(path, 'POST', body);
    });
  const save = (widgets: Widget[]) => {
    setView((v) => v && { ...v, widgets });
    void run(() => api<View>('/dashboard/layout', 'PUT', { widgets: widgets.map(({ data: _, ...w }) => w) }));
  };

  const widgets = view?.widgets ?? [];
  const reorder = (from: number, to: number) => save(move(widgets, from, to));

  return (
    <div className="stack">
      <div className="dash-head">
        <h1>Dashboard</h1>
        <button type="button" onClick={() => setEditing(!editing)}>
          {editing ? 'Done' : 'Edit layout'}
        </button>
      </div>
      {editing && view && (
        <div className="toolbar">
          <AddSelect
            label="Add widget"
            visibleLabel
            disabled={busy || widgets.length >= 40}
            onAdd={(kind) => save([...widgets, { id: `new-${Date.now()}`, kind: kind as Kind, config: {}, w: 6, h: 2 }])}
          >
            <option value="">Choose…</option>
            {(Object.keys(titles) as Kind[]).map((k) => (
              <option key={k} value={k}>
                {titles[k]}
              </option>
            ))}
          </AddSelect>
          <ConfirmButton
            label="Reset to default"
            confirmLabel="Confirm reset layout"
            disabled={busy}
            onConfirm={() => void run(() => api<View>('/dashboard/layout', 'DELETE'))}
          />
        </div>
      )}
      <p role="status" className="muted">
        {busy ? 'Saving…' : ''}
      </p>
      {error && <ErrorNotice message={error} />}
      {loaded.error && <ErrorNotice message={loaded.error} onRetry={loaded.reload} />}
      {!view && !loaded.error && <Skeleton rows={6} />}
      {view && widgets.length === 0 && <p>No widgets. Choose “Edit layout” to add one.</p>}
      {view && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          accessibility={{
            announcements: sortAnnouncements(
              widgets.map((w) => w.id),
              (id) => {
                const widget = widgets.find((w) => w.id === id);
                return widget ? titles[widget.kind] : 'widget';
              },
            ),
          }}
          onDragEnd={({ active, over }) => {
            if (over && active.id !== over.id)
              reorder(
                widgets.findIndex((w) => w.id === active.id),
                widgets.findIndex((w) => w.id === over.id),
              );
          }}
        >
          <SortableContext items={widgets.map((w) => w.id)} strategy={rectSortingStrategy}>
            <div className="dash-grid">
              {widgets.map((widget, index) => (
                <Card
                  key={widget.id}
                  widget={widget}
                  index={index}
                  count={widgets.length}
                  editing={editing}
                  collections={view.collections}
                  act={act}
                  change={(patch) => save(widgets.map((w) => (w.id === widget.id ? { ...w, ...patch } : w)))}
                  move={(to) => reorder(index, to)}
                  remove={() => save(widgets.filter((w) => w.id !== widget.id))}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}

export const dashboardPages: Page[] = [{ path: '/', label: 'Dashboard', component: Dashboard }];
