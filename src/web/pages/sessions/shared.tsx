import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : 'Request failed');
export const formatTime = (value: string | null): string => (value ? new Date(value).toLocaleString() : '—');

/** GET with loading, error and reload. Data from a previous path is never shown for a new one. */
export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string }>({ path, data: null, error: '' });
  const [version, setVersion] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is not read; changing it is how reload() refetches
  useEffect(() => {
    let current = true;
    api<T>(path).then(
      (data) => current && setState({ path, data, error: '' }),
      (e: unknown) => current && setState((s) => ({ path, data: s.path === path ? s.data : null, error: errorText(e) })),
    );
    return () => {
      current = false;
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const fresh = state.path === path;
  return { data: fresh ? state.data : null, error: fresh ? state.error : '', reload };
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" className="skeleton">
      <span className="visually-hidden">Loading…</span>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: identical static placeholders
        <div key={i} />
      ))}
    </div>
  );
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="notice" role="alert">
      <span className="error">{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
