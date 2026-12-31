import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { ErrorNotice, errorText } from '../sessions/shared';
import { type Claim, ClaimCard } from './parts';

interface Result {
  claims: Claim[];
  sources: { kind: string; refId: string; title: string; href: string; excerpt: string }[];
  answer: string | null;
  citations: string[];
  verified: boolean;
  notice: string | null;
}

export function Query() {
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState('');

  async function ask(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setOpen('');
    try {
      setResult(await api<Result>('/insights/query', 'POST', { question }));
    } catch (e) {
      setResult(null);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const cited = result?.claims.find((c) => c.id === open);

  return (
    <section className="stack" aria-label="Ask your sessions">
      <form className="toolbar" onSubmit={(e) => void ask(e)}>
        <label className="grow">
          Ask a question about your sessions
          <input value={question} minLength={2} maxLength={1000} required onChange={(e) => setQuestion(e.target.value)} />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Searching…' : 'Ask'}
        </button>
      </form>
      {error && <ErrorNotice message={error} />}
      {/* Mounted before the answer, so the answer is announced. */}
      <div aria-live="polite">
        {result && (
          <div className="card stack">
            {result.notice && (
              <p>
                <strong>{result.notice}</strong>
              </p>
            )}
            {result.answer && (
              <>
                <p className="content">{result.answer}</p>
                {!result.verified && (
                  <p>
                    <span className="chip">⚠ Unverified: no claim citations</span>
                  </p>
                )}
                <ul className="chips">
                  {result.citations.map((id, i) => (
                    <li key={id}>
                      <button type="button" className="chip" aria-expanded={open === id} onClick={() => setOpen(open === id ? '' : id)}>
                        Claim {i + 1}
                      </button>
                    </li>
                  ))}
                </ul>
                {cited && <ClaimCard claim={cited} />}
              </>
            )}
            {result.claims.length === 0 && result.sources.length === 0 && <p className="muted">Nothing stored matches this question.</p>}
            {result.claims.length > 0 && (
              <details open={!result.answer}>
                <summary>Retrieved claims ({result.claims.length})</summary>
                <ul className="plain-list">
                  {result.claims.map((c) => (
                    <li key={c.id} className="insight-row">
                      <ClaimCard claim={c} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {result.sources.length > 0 && (
              <details open={!result.answer}>
                <summary>Matching sources ({result.sources.length})</summary>
                <ul className="plain-list">
                  {result.sources.map((s) => (
                    <li key={s.href} className="insight-row wrap">
                      <Link to={s.href}>{s.title}</Link> <span className="muted">{s.kind}</span>
                      <blockquote className="insight-quote">{s.excerpt}</blockquote>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
