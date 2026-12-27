import { type FormEvent, useState } from 'react';
import { api } from '../../api';
import { ErrorNotice, errorText, Skeleton, useLoad } from '../sessions/shared';

function Timezone({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const zones = [...new Set([initial, 'UTC', ...Intl.supportedValuesOf('timeZone')])];

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await api('/auth/timezone', 'PUT', { timezone: value });
      setMessage('Time zone saved.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="toolbar" onSubmit={(e) => void save(e)}>
        <label>
          Time zone
          <select value={value} onChange={(e) => setValue(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={busy}>
          Save time zone
        </button>
      </form>
      <p role="status" className="muted">
        {message}
      </p>
      {error && <ErrorNotice message={error} />}
    </>
  );
}

function Password() {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true);
    setMessage('');
    setError('');
    try {
      await api('/auth/password', 'POST', { currentPassword: form.get('current'), newPassword: form.get('next') });
      formElement.reset();
      setMessage('Password changed. Other sessions were signed out.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="toolbar" onSubmit={(e) => void save(e)}>
        <label>
          Current password
          <input name="current" type="password" required autoComplete="current-password" />
        </label>
        <label>
          New password
          <input name="next" type="password" required minLength={10} maxLength={200} autoComplete="new-password" />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Changing…' : 'Change password'}
        </button>
      </form>
      <p role="status" className="muted">
        {message}
      </p>
      {error && <ErrorNotice message={error} />}
    </>
  );
}

export function Account() {
  const { data, error, reload } = useLoad<{ user: { email: string; timezone: string } | null }>('/auth/state');
  return (
    <section className="stack" aria-labelledby="account-heading">
      <h2 id="account-heading">Account</h2>
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={2} />}
      {data?.user && (
        <>
          <p className="muted wrap">{data.user.email}</p>
          <Timezone initial={data.user.timezone} />
          <Password />
        </>
      )}
    </section>
  );
}
