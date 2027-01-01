import { type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { ApiError, api } from '../../api';
import { useReturnFocus } from '../../discard';
import { Skeleton } from '../sessions/shared';

export const errorText = (e: unknown): string => {
  if (e instanceof ApiError) return [e.message, ...e.details].join('\n');
  return e instanceof Error ? e.message : 'Something went wrong';
};

/** False for the first render: a live region is only announced when its text arrives after it. */
export function useMounted() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}

/** GET with reload; `url` null skips the request. */
export function useLoad<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string }>({ url: null, data: null, error: '' });
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is not read; changing it is how reload() refetches
  useEffect(() => {
    if (url === null) return;
    let live = true;
    api<T>(url).then(
      (data) => live && setState({ url, data, error: '' }),
      // A failed reload keeps what is shown, so the forms built from it keep their unsaved edits.
      (e) => live && setState((s) => ({ url, data: s.url === url ? s.data : null, error: errorText(e) })),
    );
    return () => {
      live = false;
    };
  }, [url, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state.url === url ? state.data : null, error: state.url === url ? state.error : '', reload };
}

export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="error note" role="alert">
      {error}
      {onRetry && (
        <>
          {' '}
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </>
      )}
    </div>
  );
}

export function Loadable<T>({ load, children }: { load: { data: T | null; error: string; reload: () => void }; children: (data: T) => ReactNode }) {
  const error = <ErrorNote error={load.error} onRetry={load.reload} />;
  if (load.data === null) return load.error ? error : <Skeleton />;
  return (
    <>
      {error}
      {children(load.data)}
    </>
  );
}

/** Two-step inline confirmation instead of a browser dialog. */
export function ConfirmButton({
  label,
  name,
  confirmLabel,
  onConfirm,
  disabled,
}: {
  label: string;
  /** Accessible name, when the visible label alone does not say what it acts on. */
  name?: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const trigger = useReturnFocus();
  if (!asking)
    return (
      <button type="button" ref={trigger.ref} aria-label={name} disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
    <span className="confirm" role="group" aria-label={confirmLabel}>
      <button
        type="button"
        className="danger"
        onClick={() => {
          setAsking(false);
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
          setAsking(false);
          trigger.returnFocus();
        }}
      >
        Cancel
      </button>
    </span>
  );
}

/** A select whose choice is added by its button, so that arrowing through the options adds nothing. */
export function AddSelect({
  label,
  visibleLabel,
  disabled,
  onAdd,
  children,
}: {
  label: string;
  visibleLabel?: boolean;
  disabled?: boolean;
  onAdd: (value: string) => void;
  children: ReactNode;
}) {
  const [value, setValue] = useState('');
  const id = useId();
  const select = (
    <select id={id} aria-label={visibleLabel ? undefined : label} value={value} disabled={disabled} onChange={(e) => setValue(e.target.value)}>
      {children}
    </select>
  );
  return (
    <div className="add-select">
      {visibleLabel ? (
        <label htmlFor={id}>
          {label}
          {select}
        </label>
      ) : (
        select
      )}
      <button
        type="button"
        aria-label={label}
        disabled={disabled || !value}
        onClick={() => {
          onAdd(value);
          setValue('');
        }}
      >
        Add
      </button>
    </div>
  );
}

export function AiNotice({ available }: { available: boolean | undefined }) {
  const mounted = useMounted();
  if (available !== false) return null;
  return (
    <p className="ai-notice" role="status">
      {mounted && (
        <>
          <strong>AI is not available</strong> (no API key). Deterministic work runs normally; anything that needs a model is recorded as waiting and is not
          guessed.
        </>
      )}
    </p>
  );
}

export const move = <T,>(list: T[], from: number, to: number): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};
