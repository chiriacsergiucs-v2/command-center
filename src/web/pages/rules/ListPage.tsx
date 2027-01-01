import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { RuleDefinition } from '../../../shared/rules';
import { api } from '../../api';
import { ErrorText } from '../../ui';
import { AiNotice, ErrorNote, errorText, Loadable, useLoad } from '../collections/util';
import { needsAi } from './model';

type Rule = RuleDefinition & { id: string; version: number; lastRun: { status: string; error: string | null; finishedAt: string | null } | null };

export function ListPage() {
  const load = useLoad<{ rules: Rule[]; aiAvailable: boolean }>('/rules');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');

  async function toggle(rule: Rule, enabled: boolean) {
    setPending(rule.id);
    setError('');
    try {
      await api(`/rules/${rule.id}/enabled`, 'PATCH', { enabled });
      load.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending('');
    }
  }

  return (
    <>
      <h1>Rules</h1>
      <div className="toolbar">
        <Link className="button" to="/rules/new">
          New rule
        </Link>
      </div>
      <ErrorNote error={error} />
      <Loadable load={load}>
        {({ rules, aiAvailable }) => (
          <>
            {rules.some(needsAi) && <AiNotice available={aiAvailable} />}
            {rules.length === 0 ? (
              <p>No rules yet.</p>
            ) : (
              <ul className="plain">
                {rules.map((r) => (
                  <li key={r.id} className="row">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        disabled={pending === r.id}
                        aria-label={`Enabled: ${r.name}`}
                        onChange={(e) => void toggle(r, e.target.checked)}
                      />
                      Enabled
                    </label>
                    <Link to={`/rules/${r.id}`}>{r.name}</Link>
                    {needsAi(r) && <span className="badge warn">{aiAvailable ? 'AI' : 'AI unavailable'}</span>}
                    <small>
                      Scope: {r.scope} · v{r.version} · {r.lastRun ? `Last run: ${r.lastRun.status}` : 'Never run'}
                    </small>
                    {r.lastRun?.error && <ErrorText text={r.lastRun.error} />}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Loadable>
    </>
  );
}
