import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ApiError, api, setCsrfToken } from './api';
import { pages } from './pages';
import { NotFound } from './ui';

interface AuthState {
  needsSetup: boolean;
  user: { email: string } | null;
  csrfToken: string | null;
}

function SignIn({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    // Cleared first, so that the same failure a second time is announced again.
    setError('');
    setBusy(true);
    const form = new FormData(event.currentTarget);
    try {
      await api(setup ? '/auth/setup' : '/auth/login', 'POST', { email: form.get('email'), password: form.get('password') });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="signin" onSubmit={submit}>
      <h1>{setup ? 'Create your account' : 'Sign in'}</h1>
      <label>
        Email
        <input name="email" type="email" required autoComplete="username" />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          required
          minLength={10}
          autoComplete={setup ? 'new-password' : 'current-password'}
          aria-describedby={error ? errorId : undefined}
        />
      </label>
      {error && (
        <p id={errorId} className="error" role="alert">
          {error}
        </p>
      )}
      {/* aria-disabled rather than disabled, which would drop keyboard focus. */}
      <button type="submit" aria-disabled={busy}>
        {busy ? (setup ? 'Creating account…' : 'Signing in…') : setup ? 'Create account' : 'Sign in'}
      </button>
    </form>
  );
}

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [error, setError] = useState('');
  const { pathname } = useLocation();
  const refresh = useCallback(() => {
    setError('');
    api<AuthState>('/auth/state').then(
      (state) => {
        setCsrfToken(state.csrfToken);
        setAuth(state);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : 'Request failed'),
    );
  }, []);
  const signOut = () =>
    api('/auth/logout', 'POST').then(refresh, (e: unknown) => {
      // An expired sign-in ends at the sign-in form either way; anything else is shown.
      if (e instanceof ApiError && e.status === 401) refresh();
      else setError(e instanceof Error ? e.message : 'Sign out failed');
    });
  useEffect(() => {
    const page = pages
      .filter((p) => pathname === p.path || pathname.startsWith(`${p.path.replace(/\/$/, '')}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    document.title = page ? `${page.label} · Command Center` : 'Command Center';
  }, [pathname]);
  useEffect(refresh, [refresh]);
  // On a phone the navigation scrolls sideways: bring the current page's link into view.
  const signedIn = Boolean(auth?.user);
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname is not read; the active link changes with it
  useEffect(() => {
    const active = signedIn ? document.querySelector<HTMLElement>('nav[aria-label="Main"] a.active') : null;
    const bar = active?.parentElement;
    if (active && bar) bar.scrollLeft = active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2;
  }, [pathname, signedIn]);

  const failure = error && (
    <p className="error loading" role="alert">
      {error}{' '}
      <button type="button" onClick={refresh}>
        Retry
      </button>
    </p>
  );
  if (!auth) return failure || <p className="loading">Loading…</p>;
  if (!auth.user) return <SignIn setup={auth.needsSetup} onDone={refresh} />;

  return (
    <div className="layout">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <nav aria-label="Main">
        {pages.map((page) => (
          <NavLink key={page.path} to={page.path} end={page.path === '/'}>
            {page.label}
          </NavLink>
        ))}
        <button type="button" className="link" onClick={() => void signOut()}>
          Sign out
        </button>
      </nav>
      <main id="main" tabIndex={-1}>
        {failure}
        <Routes>
          {pages.map((page) => (
            <Route key={page.path} path={page.route ?? page.path} element={<page.component />} />
          ))}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}
