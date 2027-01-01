import { type FormEvent, useState } from 'react';
import { SESSION_EXPORT_SCHEMA } from '../../../shared/session-export';
import { api } from '../../api';
import { useReturnFocus } from '../../discard';
import { ErrorNotice, errorText, formatTime, Skeleton, useLoad } from '../sessions/shared';

interface Token {
  id: string;
  label: string;
  source: string;
  source_label: string;
  can_write_items: boolean;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}
interface Created {
  id: string;
  token: string;
  label: string;
  source: string;
}

function curlExample(token: string, source: string): string {
  const body = {
    schema: SESSION_EXPORT_SCHEMA,
    source: { id: source },
    session: { external_id: 'example-1', revision: 1, status: 'active', title: 'First session', started_at: new Date().toISOString() },
    messages: [{ index: 0, role: 'user', content: 'Hello' }],
    mode: 'full',
  };
  return `curl -X POST '${window.location.origin}/api/v1/ingest/sessions' \\
  -H 'Authorization: Bearer ${token}' \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify(body)}'`;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  function copy() {
    // navigator.clipboard is missing on plain-HTTP origins.
    if (!navigator.clipboard) return setStatus('Copy unavailable; select the text instead');
    navigator.clipboard.writeText(text).then(
      () => setStatus('Copied'),
      () => setStatus('Copy failed; select the text instead'),
    );
  }
  return (
    <div className="notice">
      <button type="button" onClick={copy}>
        {label}
      </button>
      <span role="status" className="muted">
        {status}
      </span>
    </div>
  );
}

function TokenRow({ token, onRevoked }: { token: Token; onRevoked: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useReturnFocus();
  const cancel = () => {
    setConfirming(false);
    trigger.returnFocus();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function revoke() {
    setBusy(true);
    setError('');
    try {
      await api(`/tokens/${encodeURIComponent(token.id)}`, 'DELETE');
      setConfirming(false);
      onRevoked();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="card wrap stack">
      <div>
        <strong>{token.label}</strong> <span className="chip">{token.revoked_at ? 'revoked' : 'active'}</span>
        <div className="muted">
          source {token.source}
          {token.can_write_items && ' · may write items'} · created {formatTime(token.created_at)} · last used{' '}
          {token.last_used_at ? formatTime(token.last_used_at) : 'never'}
          {token.revoked_at && ` · revoked ${formatTime(token.revoked_at)}`}
        </div>
      </div>
      {!token.revoked_at && !confirming && (
        <div>
          <button type="button" ref={trigger.ref} aria-label={`Revoke token ${token.label}`} onClick={() => setConfirming(true)}>
            Revoke…
          </button>
        </div>
      )}
      {!token.revoked_at && confirming && (
        // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
        <div className="confirm stack" role="group" aria-label={`Confirm revoking ${token.label}`}>
          <p>Revoke “{token.label}”? Clients using it will be rejected.</p>
          <div className="notice">
            {/* biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation the user just asked for */}
            <button type="button" autoFocus disabled={busy} onClick={cancel}>
              Cancel
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => void revoke()}>
              {busy ? 'Revoking…' : 'Revoke token'}
            </button>
          </div>
        </div>
      )}
      {error && <ErrorNotice message={error} />}
    </li>
  );
}

export function Tokens() {
  const { data, error, reload } = useLoad<{ tokens: Token[] }>('/tokens');
  const [created, setCreated] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    setBusy(true);
    setCreateError('');
    try {
      const result = await api<Created>('/tokens', 'POST', {
        label: value('label'),
        source: { slug: value('slug'), label: value('sourceLabel') || undefined },
        can_write_items: form.get('items') === 'on',
      });
      setCreated(result);
      formElement.reset();
      reload();
    } catch (e) {
      setCreateError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const example = created && curlExample(created.token, created.source);

  return (
    <section className="stack" aria-labelledby="tokens-heading">
      <h2 id="tokens-heading">Ingestion tokens</h2>
      <form className="toolbar" onSubmit={(e) => void create(e)}>
        <label>
          Token label
          <input name="label" required maxLength={100} />
        </label>
        <label>
          Source ID
          <input
            name="slug"
            required
            maxLength={100}
            pattern="[A-Za-z0-9][A-Za-z0-9._\-]*"
            title="Letters, digits, dot, underscore and hyphen; starts with a letter or digit"
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label>
          Source name (optional)
          <input name="sourceLabel" maxLength={200} />
        </label>
        <label className="check">
          <input type="checkbox" name="items" /> Allow writing items
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create token'}
        </button>
      </form>
      {createError && <ErrorNotice message={createError} />}
      {created && example && (
        <section className="card stack wrap" aria-label="New token">
          <p>
            <strong>Copy this token now. It will not be shown again.</strong>
          </p>
          <pre className="code">{created.token}</pre>
          <CopyButton key={`t-${created.id}`} text={created.token} label="Copy token" />
          <p>Send a first session:</p>
          <pre className="code">{example}</pre>
          <CopyButton key={`c-${created.id}`} text={example} label="Copy curl command" />
          <div>
            <button type="button" onClick={() => setCreated(null)}>
              Done
            </button>
          </div>
        </section>
      )}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={2} />}
      {data && data.tokens.length === 0 && <p className="muted">No tokens yet. Create one above to start sending sessions.</p>}
      {data && data.tokens.length > 0 && (
        <ul className="plain-list">
          {data.tokens.map((t) => (
            <TokenRow key={t.id} token={t} onRevoked={reload} />
          ))}
        </ul>
      )}
    </section>
  );
}
