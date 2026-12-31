import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ErrorNotice, Skeleton, useLoad } from '../sessions/shared';

export interface Source {
  sessionId: string | null;
  title: string;
  href: string | null;
  excerpt: string | null;
  deleted: boolean;
}
export interface Claim {
  id: string;
  entityId: string | null;
  entity: string | null;
  predicate: string;
  value: string;
  observedAt: string;
  sources: Source[];
}

export function SourceLink({ source }: { source: Source }) {
  return (
    <div className="wrap">
      {source.href ? <Link to={source.href}>{source.title}</Link> : <span className="muted">{source.title}</span>}
      {source.excerpt && <blockquote className="insight-quote">{source.excerpt}</blockquote>}
      {!source.excerpt && source.deleted && source.href && <span className="muted"> (excerpt removed)</span>}
    </div>
  );
}

export function ClaimCard({ claim }: { claim: Claim }) {
  return (
    <div className="wrap">
      <strong>{claim.entity ?? 'Unknown subject'}</strong> — {claim.predicate}: {claim.value}
      <div className="muted">observed {new Date(claim.observedAt).toLocaleDateString(undefined, { timeZone: 'UTC' })}</div>
      {claim.sources.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
        <SourceLink key={i} source={s} />
      ))}
    </div>
  );
}

/** Loading, error and retry around one GET. */
export function Loaded<T>({ path, children }: { path: string; children: (data: T, reload: () => void) => ReactNode }) {
  const { data, error, reload } = useLoad<T>(path);
  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) return <Skeleton />;
  return <>{children(data, reload)}</>;
}
