import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ApiError, api, setCsrfToken } from './api';
import { pages } from './pages';

interface AuthState {
  needsSetup: boolean;
  user: { email: string } | null;
  csrfToken: string | null;
}

function SignIn({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(setup ? '/auth/setup' : '/auth/login', 'POST', { email: form.get('email'), password: form.get('password') });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed');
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
        <input name="password" type="password" required minLength={10} autoComplete={setup ? 'new-password' : 'current-password'} />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit">{setup ? 'Create account' : 'Sign in'}</button>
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
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </div>
  );
}
