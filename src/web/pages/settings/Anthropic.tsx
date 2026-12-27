import { type FormEvent, useState } from 'react';
import { api } from '../../api';
import { ErrorNotice, errorText, Skeleton, useLoad } from '../sessions/shared';

interface Price {
  model: string;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
}
interface State {
  configured: boolean;
  maskedKey: string | null;
  keyError: string | null;
  defaultModel: string;
  monthlyLimitUsd: number | null;
  tokenCap: number | null;
  spentThisMonthUsd: number;
  prices: Price[];
}

const PRICE_FIELDS = [
  ['inputUsd', 'Input'],
  ['outputUsd', 'Output'],
  ['cacheReadUsd', 'Cache read'],
  ['cacheWriteUsd', 'Cache write'],
] as const;

export function Anthropic() {
  const { data, error, reload } = useLoad<State>('/anthropic');
  const models = useLoad<{ models: { id: string; name: string }[]; error: string | null }>(`/anthropic/models?k=${data?.maskedKey ?? ''}`);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<string>): Promise<boolean> {
    setBusy(true);
    setStatus('');
    setFailure('');
    try {
      setStatus(await action());
      return true;
    } catch (e) {
      setFailure(errorText(e));
      return false;
    } finally {
      setBusy(false);
      reload();
    }
  }

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = new FormData(form).get('key');
    if (
      await run(async () => {
        await api('/anthropic/key', 'PUT', { key });
        return 'Key saved.';
      })
    )
      form.reset();
  }

  function saveLimits(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const number = (name: string) => (String(form.get(name)).trim() === '' ? null : Number(form.get(name)));
    void run(async () => {
      await api('/anthropic/settings', 'PUT', { defaultModel: form.get('model'), monthlyLimitUsd: number('limit'), tokenCap: number('cap') });
      return 'Settings saved.';
    });
  }

  function savePrice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      await api('/anthropic/prices', 'PUT', {
        model: form.get('model'),
        ...Object.fromEntries(PRICE_FIELDS.map(([name]) => [name, Number(form.get(name))])),
      });
      return 'Price saved.';
    });
  }

  return (
    <section className="stack" aria-labelledby="anthropic-heading">
      <h2 id="anthropic-heading">Anthropic</h2>
      <p role="status" className="muted">
        {status}
      </p>
      {failure && <ErrorNotice message={failure} />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!data && !error && <Skeleton rows={3} />}
      {data && (
        <>
          <form className="card stack" onSubmit={(e) => void saveKey(e)}>
            <p>
              {data.configured ? (
                <>
                  Key saved: <code>{data.maskedKey}</code>
                </>
              ) : (
                'No API key saved. AI features stay off until you add one.'
              )}
            </p>
            {data.keyError && <p className="error">{data.keyError}</p>}
            <label>
              {data.configured ? 'Replace API key' : 'API key'}
              <input name="key" type="password" autoComplete="off" required minLength={8} />
            </label>
            <div className="toolbar">
              <button type="submit" disabled={busy}>
                Save key
              </button>
              <button
                type="button"
                disabled={busy || !data.configured}
                onClick={() =>
                  void run(async () => {
                    const result = await api<{ ok: boolean; model: string; costUsdMicros: number; error: string | null }>('/anthropic/test', 'POST');
                    if (!result.ok) throw new Error(result.error ?? 'Test failed');
                    return `Connection works (${result.model}), cost $${(result.costUsdMicros / 1e6).toFixed(6)}.`;
                  })
                }
              >
                Test connection
              </button>
              <button
                type="button"
                disabled={busy || !data.configured}
                onClick={() => {
                  if (window.confirm('Remove the saved API key?'))
                    void run(async () => {
                      await api('/anthropic/key', 'DELETE');
                      return 'Key removed.';
                    });
                }}
              >
                Remove key
              </button>
            </div>
          </form>
          <form
            key={`${data.defaultModel}:${data.monthlyLimitUsd}:${data.tokenCap}:${models.data?.models.length ?? 0}`}
            className="card stack"
            onSubmit={saveLimits}
          >
            <label>
              Default model
              <select name="model" defaultValue={data.defaultModel}>
                {!models.data?.models.some((m) => m.id === data.defaultModel) && <option value={data.defaultModel}>{data.defaultModel}</option>}
                {models.data?.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            {(models.error || models.data?.error) && <p className="error">{models.error || models.data?.error}</p>}
            <label>
              Monthly spend limit, USD (empty: no limit)
              <input name="limit" type="number" min={0} step="any" defaultValue={data.monthlyLimitUsd ?? ''} />
            </label>
            <label>
              Token cap per execution, input plus output (empty: no cap)
              <input name="cap" type="number" min={1} step={1} defaultValue={data.tokenCap ?? ''} />
            </label>
            <p className="muted">Spent this month: ${data.spentThisMonthUsd.toFixed(4)}</p>
            <div>
              <button type="submit" disabled={busy}>
                Save settings
              </button>
            </div>
          </form>
          <details className="card">
            <summary>Prices, USD per million tokens</summary>
            {data.prices.map((p) => (
              <form key={`${p.model}:${p.inputUsd}:${p.outputUsd}:${p.cacheReadUsd}:${p.cacheWriteUsd}`} className="toolbar" onSubmit={savePrice}>
                <input type="hidden" name="model" value={p.model} />
                <strong>{p.model}</strong>
                {PRICE_FIELDS.map(([name, title]) => (
                  <label key={name}>
                    {title}
                    <input name={name} type="number" min={0} step="any" defaultValue={p[name]} required />
                  </label>
                ))}
                <button type="submit" disabled={busy}>
                  Save
                </button>
              </form>
            ))}
            <form className="toolbar" onSubmit={savePrice}>
              <label>
                Model
                <input name="model" required />
              </label>
              {PRICE_FIELDS.map(([name, title]) => (
                <label key={name}>
                  {title}
                  <input name={name} type="number" min={0} step="any" required />
                </label>
              ))}
              <button type="submit" disabled={busy}>
                Add price
              </button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}
