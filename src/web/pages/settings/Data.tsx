import { type FormEvent, useState } from 'react';
import { api, apiBlob } from '../../api';
import { useReturnFocus } from '../../discard';
import { ErrorNotice, errorText, formatTime, Skeleton, useLoad } from '../sessions/shared';

interface Backup {
  name: string;
  size: number;
  createdAt: string;
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function Download({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useReturnFocus();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function download(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const url = URL.createObjectURL(await apiBlob(`/data/backups/${encodeURIComponent(name)}`, { password }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      // Some browsers read the URL after click() returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setOpen(false);
      setPassword('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <div>
        <button type="button" aria-label={`Download ${name}`} ref={trigger.ref} onClick={() => setOpen(true)}>
          Download…
        </button>
      </div>
    );
  return (
    <form className="stack" aria-label={`Download ${name}`} onSubmit={(e) => void download(e)}>
      <label>
        Password
        {/* biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field */}
        <input type="password" autoFocus value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <ErrorNotice message={error} />}
      <div className="notice">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setPassword('');
            setError('');
            trigger.returnFocus();
          }}
        >
          Cancel
        </button>
        <button type="submit" disabled={busy || !password}>
          {busy ? 'Downloading…' : 'Download'}
        </button>
      </div>
      {!password && <p className="muted">Enter your password to enable Download.</p>}
    </form>
  );
}

function Backups() {
  const { data, error, reload } = useLoad<{ backups: Backup[] }>('/data/backups');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [createError, setCreateError] = useState('');

  async function create() {
    setBusy(true);
    setMessage('');
    setCreateError('');
    try {
      const { name } = await api<{ name: string }>('/data/backups', 'POST');
      setMessage(`Created ${name}.`);
      reload();
    } catch (e) {
      setCreateError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <h3>Backups</h3>
      <div>
        <button type="button" disabled={busy} onClick={() => void create()}>
          {busy ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
      <p role="status" className="muted wrap">
        {message}
      </p>
      {createError && <ErrorNotice message={createError} />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={2} />}
      {data && data.backups.length === 0 && <p className="muted">No backups yet.</p>}
      {data && data.backups.length > 0 && (
        <ul className="plain-list">
          {data.backups.map((b) => (
            <li key={b.name} className="card wrap">
              <div>{b.name}</div>
              <div className="muted">
                {size(b.size)} · {formatTime(b.createdAt)}
              </div>
              <Download name={b.name} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DeleteAll() {
  const [open, setOpen] = useState(false);
  const trigger = useReturnFocus();
  const [confirm, setConfirm] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/data/delete-all', 'POST', { confirm, password });
      // The account is gone; reload into first-run setup.
      window.location.assign('/');
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  function close() {
    setOpen(false);
    setConfirm('');
    setPassword('');
    setError('');
    trigger.returnFocus();
  }

  if (!open)
    return (
      <div>
        <button type="button" ref={trigger.ref} onClick={() => setOpen(true)}>
          Delete all data…
        </button>
      </div>
    );
  return (
    <form className="confirm stack" aria-label="Delete all data" onSubmit={(e) => void remove(e)}>
      <p>
        This deletes your account, sessions, collections, rules, prompts and tokens. Backup files are deleted too; only the audit log is kept. This cannot be
        undone.
      </p>
      <label>
        Type DELETE to confirm
        {/* biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation the user just asked for */}
        <input autoFocus value={confirm} autoComplete="off" autoCapitalize="characters" onChange={(e) => setConfirm(e.target.value)} />
      </label>
      <label>
        Password
        <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <ErrorNotice message={error} />}
      <div className="notice">
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button type="submit" className="danger" disabled={busy || confirm !== 'DELETE' || !password}>
          {busy ? 'Deleting…' : 'Delete everything'}
        </button>
      </div>
      {(confirm !== 'DELETE' || !password) && <p>Type DELETE and enter your password to enable Delete everything.</p>}
    </form>
  );
}

export function Data() {
  return (
    <section className="stack" aria-labelledby="data-heading">
      <h2 id="data-heading">Data</h2>
      <div>
        <a className="button" href="/api/data/export" download>
          Download data export
        </a>
      </div>
      <Backups />
      <h3>Delete</h3>
      <DeleteAll />
    </section>
  );
}
