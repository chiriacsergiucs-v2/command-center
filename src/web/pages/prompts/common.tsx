import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { DiffPart } from '../../../shared/prompts.js';
import { ApiError, api } from '../../api';
import { useReturnFocus } from '../../discard';
import { lifted, sortAnnouncements } from '../../dnd';
import { move, useMounted } from '../collections/util';
import './prompts.css';

export const message = (e: unknown) => (e instanceof Error ? e.message : 'Request failed');
const needsKey = (e: unknown) => e instanceof ApiError && e.status === 409 && e.message === 'API key required';
export const newId = () => `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
export const label = (kind: string) => kind.replaceAll('_', ' ');
export const when = (iso: string) => new Date(iso).toLocaleString();

export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path });
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is not read; changing it is how reload() refetches
  useEffect(() => {
    let live = true;
    api<T>(path).then(
      (data) => live && setState({ path, data }),
      (e: unknown) => live && setState((s) => ({ ...s, path, error: message(e) })),
    );
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  // Never the previous path's data under a new selection.
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload };
}

/** Runs one async action at a time and keeps its error for display. */
export function useAction() {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { error, busy, run, clear: () => setError(null) };
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  if (needsKey(error)) return <KeyRequired />;
  return (
    <p className="error" role="alert">
      {typeof error === 'string' ? error : message(error)}
      {retry && (
        <>
          {' '}
          <button type="button" onClick={retry}>
            Retry
          </button>
        </>
      )}
    </p>
  );
}

/** A save refused because another tab or client saved a newer version. The draft stays until the user decides. */
export const isStale = (e: unknown) => e instanceof ApiError && e.status === 409 && e.message === 'The prompt changed since you loaded it';

export function StaleNote({ promptId, busy, onSave }: { promptId: string; busy: boolean; onSave: (baseVersion: number) => void }) {
  const latest = useLoad<{ version: { version: number; body: string } }>(`/prompts/${promptId}`);
  return (
    <div className="card ps-notice" role="alert">
      <p>A newer version of this prompt was saved elsewhere. Your changes are still here.</p>
      <ErrorNote error={latest.error} retry={latest.reload} />
      {latest.data && (
        <>
          <details>
            <summary>Show version {latest.data.version.version}</summary>
            <pre className="ps-text">{latest.data.version.body}</pre>
          </details>
          <button type="button" disabled={busy} onClick={() => onSave(latest.data!.version.version)}>
            Save mine as the newest version
          </button>
        </>
      )}
    </div>
  );
}

export function KeyRequired() {
  const mounted = useMounted();
  return (
    <p className="ps-notice" role="status">
      {mounted && (
        <>
          <strong>API key required.</strong> AI actions need an Anthropic API key. Add one in Settings; everything else works without it.
        </>
      )}
    </p>
  );
}

/** Two-step in-page confirmation. */
export function Confirm({
  children,
  question,
  confirmLabel = 'Confirm',
  onConfirm,
  disabled,
  name,
  describedBy,
}: {
  /** Accessible name, when the visible label alone does not say what it acts on. */
  name?: string;
  /** Id of the text saying what it acts on, where the name must stay the visible one. */
  describedBy?: string;
  children: ReactNode;
  question: string;
  confirmLabel?: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useReturnFocus();
  if (!open)
    return (
      <button type="button" ref={trigger.ref} aria-label={name} aria-describedby={describedBy} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </button>
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
    <span className="ps-confirm" role="group" aria-label={question}>
      <span>{question}</span>
      <button
        type="button"
        className="danger"
        onClick={() => {
          setOpen(false);
          onConfirm();
          trigger.returnFocus();
        }}
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        // biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation, on the choice that changes nothing
        autoFocus
        onClick={() => {
          setOpen(false);
          trigger.returnFocus();
        }}
      >
        Cancel
      </button>
    </span>
  );
}

export function DiffView({ parts, side }: { parts: DiffPart[]; side?: 'before' | 'after' }) {
  const shown = parts.filter((p) => (side === 'before' ? p.type !== 'added' : side === 'after' ? p.type !== 'removed' : true));
  return (
    <pre className="ps-text">
      {shown.map((p, i) =>
        // biome-ignore lint/suspicious/noArrayIndexKey: diff parts are static text with no state and repeat, so position is their identity
        p.type === 'added' ? <ins key={i}>{p.value}</ins> : p.type === 'removed' ? <del key={i}>{p.value}</del> : <span key={i}>{p.value}</span>,
      )}
    </pre>
  );
}

function SortableRow({ id, name, onUp, onDown, children }: { id: string; name: string; onUp?: () => void; onDown?: () => void; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      className="card ps-row"
      style={{ transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.6 : 1, ...lifted(isDragging) }}
    >
      <span className="ps-order">
        <button
          type="button"
          className="ps-handle"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${name}. Press space, then arrow keys.`}
        >
          ⠿
        </button>
        <button type="button" aria-label={`Move ${name} up`} disabled={!onUp} onClick={onUp}>
          ↑
        </button>
        <button type="button" aria-label={`Move ${name} down`} disabled={!onDown} onClick={onDown}>
          ↓
        </button>
      </span>
      <div className="ps-grow">{children}</div>
    </li>
  );
}

export function SortableList<T extends { id: string }>({
  items,
  onReorder,
  name,
  render,
}: {
  items: T[];
  onReorder: (items: T[]) => void;
  name: (item: T, index: number) => string;
  render: (item: T, index: number) => ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, scrollBehavior: 'auto' }),
  );
  const end = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((i) => i.id === active.id);
    const to = items.findIndex((i) => i.id === over.id);
    if (from >= 0 && to >= 0) onReorder(move(items, from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={end}
      accessibility={{
        announcements: sortAnnouncements(
          items.map((i) => i.id),
          (id) => {
            const index = items.findIndex((i) => i.id === id);
            const item = items[index];
            return item ? name(item, index) : 'item';
          },
        ),
      }}
    >
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <ol className="ps-list">
          {items.map((item, i) => (
            <SortableRow
              key={item.id}
              id={item.id}
              name={name(item, i)}
              onUp={i > 0 ? () => onReorder(move(items, i, i - 1)) : undefined}
              onDown={i < items.length - 1 ? () => onReorder(move(items, i, i + 1)) : undefined}
            >
              {render(item, i)}
            </SortableRow>
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}
