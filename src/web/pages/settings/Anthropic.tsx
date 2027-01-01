import { type FormEvent, useState } from 'react';
import { api } from '../../api';
import { dollars } from '../../format';
import { ConfirmButton } from '../collections/util';
import { ErrorNotice, errorText, Skeleton, useLoad } from '../sessions/shared';

interface Price {
  model: string;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  long?: { overTokens: number; inputUsd: number; outputUsd: number } | null;
}
interface State {
  configured: boolean;
  maskedKey: string | null;
  keyError: string | null;
  defaultModel: string;
  backgroundModel: string;
  batchBackground: boolean;
  pendingBatchUsd: number;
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
      await api('/anthropic/settings', 'PUT', {
        defaultModel: form.get('model'),
        backgroundModel: form.get('background'),
        batchBackground: form.get('batch') === 'on',
        monthlyLimitUsd: number('limit'),
        tokenCap: number('cap'),
      });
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
                    return `Connection works (${result.model}), cost ${dollars(result.costUsdMicros / 1e6, 6)}.`;
                  })
                }
              >
                Test connection
              </button>
              <ConfirmButton
                label="Remove key"
                confirmLabel="Remove the saved key"
                disabled={busy || !data.configured}
                onConfirm={() =>
                  void run(async () => {
                    await api('/anthropic/key', 'DELETE');
                    return 'Key removed.';
                  })
                }
              />
            </div>
          </form>
          <form
            key={`${data.defaultModel}:${data.backgroundModel}:${data.batchBackground}:${data.monthlyLimitUsd}:${data.tokenCap}`}
            className="card stack"
            onSubmit={saveLimits}
          >
            {(
              [
                ['model', 'Default model for executions', data.defaultModel],
                ['background', 'Background model (rules, summaries, queries, pipelines, editor)', data.backgroundModel],
              ] as const
            ).map(([name, title, value]) => (
              <label key={name}>
                {title}
                {/* Remounted when the list arrives, so the saved model is selected; the rest of the form keeps what was typed. */}
                <select key={models.data?.models.length ?? 0} name={name} defaultValue={value}>
                  {!models.data?.models.some((m) => m.id === value) && <option value={value}>{value}</option>}
                  {models.data?.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label className="check">
              <input name="batch" type="checkbox" defaultChecked={data.batchBackground} /> Send background AI rules and postprocessing as batches (half price;
              results can take up to 24 hours)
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
            <p className="muted">
              Spent this month: {dollars(data.spentThisMonthUsd, 4)}
              {data.pendingBatchUsd > 0 && `, plus up to ${dollars(data.pendingBatchUsd, 4)} in pending batches`}
            </p>
            <div>
              <button type="submit" disabled={busy}>
                Save settings
              </button>
            </div>
          </form>
          <details className="card">
            <summary>Prices, USD per million tokens</summary>
            {data.prices.map((p) => (
              <form
                key={`${p.model}:${p.inputUsd}:${p.outputUsd}:${p.cacheReadUsd}:${p.cacheWriteUsd}`}
                className="toolbar"
                aria-label={p.model}
                onSubmit={savePrice}
              >
                <input type="hidden" name="model" value={p.model} />
                <strong>{p.model}</strong>
                {p.long && (
                  <span className="muted">
                    Prompts over {p.long.overTokens.toLocaleString()} tokens: ${p.long.inputUsd} in, ${p.long.outputUsd} out
                  </span>
                )}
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
                <input name="model" spellCheck={false} required />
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
