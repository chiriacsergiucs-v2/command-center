import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { api, setCsrfToken } from './api';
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
  const refresh = useCallback(() => {
    void api<AuthState>('/auth/state').then((state) => {
      setCsrfToken(state.csrfToken);
      setAuth(state);
    });
  }, []);
  useEffect(refresh, [refresh]);

  if (!auth) return <p className="loading">Loading…</p>;
  if (!auth.user) return <SignIn setup={auth.needsSetup} onDone={refresh} />;

  return (
    <div className="layout">
      <nav aria-label="Main">
        {pages.map((page) => (
          <NavLink key={page.path} to={page.path} end={page.path === '/'}>
            {page.label}
          </NavLink>
        ))}
        <button type="button" className="link" onClick={() => void api('/auth/logout', 'POST').then(refresh)}>
          Sign out
        </button>
      </nav>
      <main>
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
