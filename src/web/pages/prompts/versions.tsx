import { useState } from 'react';
import type { DiffPart } from '../../../shared/prompts.js';
import { ApiError, api } from '../../api';
import { usd } from '../execution/shared';
import { Confirm, DiffView, ErrorNote, useAction, useLoad, when } from './common';
import type { Version } from './types';

interface Entry {
  version: number;
  parentVersion: number | null;
  changeSummary: string | null;
  createdAt: string;
}

function Compare({ promptId, from, to }: { promptId: string; from: number; to: number }) {
  const result = useLoad<{ diff: DiffPart[] }>(`/prompts/${promptId}/compare?from=${from}&to=${to}`);
  return (
    <>
      <ErrorNote error={result.error} retry={result.reload} />
      {result.data && (
        <div className="ps-split">
          <section>
            <h3>Version {from}</h3>
            <DiffView parts={result.data.diff} side="before" />
          </section>
          <section>
            <h3>Version {to}</h3>
            <DiffView parts={result.data.diff} side="after" />
          </section>
        </div>
      )}
    </>
  );
}

export function Versions({
  promptId,
  current,
  unsaved,
  onSaved,
  onBusy,
}: {
  onBusy: (busy: boolean) => void;
  promptId: string;
  current: number;
  /** A rollback would drop unsaved changes of the Text or Composer tab. */
  unsaved: boolean;
  onSaved: (v: Version) => void;
}) {
  const list = useLoad<{ versions: Entry[] }>(`/prompts/${promptId}/versions?at=${current}`);
  const [from, setFrom] = useState(Math.max(1, current - 1));
  const [to, setTo] = useState(current);
  const [blocked, setBlocked] = useState<number | null>(null);
  const action = useAction();
  const rollback = (version: number, unlock: boolean) =>
    void action.run(async () => {
      setBlocked(null);
      onBusy(true);
      try {
        const result = await api<{ version: Version }>(`/prompts/${promptId}/rollback`, 'POST', { version, unlock });
        onSaved(result.version);
      } catch (e) {
        if (!unlock && e instanceof ApiError && e.message.startsWith('Protected text')) setBlocked(version);
        throw e;
      } finally {
        onBusy(false);
      }
    });
  const options = list.data?.versions.map((v) => (
    <option key={v.version} value={v.version}>
      v{v.version}
    </option>
  ));
  return (
    <div>
      <ErrorNote error={list.error} retry={list.reload} />
      <ErrorNote error={action.error} />
      {unsaved && <p className="ps-notice">Save or discard your unsaved changes before rolling back.</p>}
      {blocked !== null && (
        // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
        <div className="card ps-notice" role="group" aria-label="Confirm unlock">
          <p>Rolling back to version {blocked} changes protected text. Unlock the affected text and roll back? This is audited.</p>
          <div className="toolbar">
            <button type="button" className="primary" onClick={() => rollback(blocked, true)}>
              Unlock and roll back
            </button>
            <button
              type="button"
              // biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation, on the choice that changes nothing
              autoFocus
              onClick={() => {
                setBlocked(null);
                action.clear();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <ul className="ps-list">
        {list.data?.versions.map((v) => (
          <li key={v.version} className="card ps-head">
            <div className="ps-grow">
              <strong id={`version-${v.version}`}>
                v{v.version}
                {v.version === current ? ' (current)' : ''}
              </strong>{' '}
              {v.changeSummary}
              <div className="ps-muted">{when(v.createdAt)}</div>
            </div>
            {v.version !== current && (
              <Confirm
                question={`Roll back to v${v.version}? A new version is created.`}
                confirmLabel="Roll back"
                describedBy={`version-${v.version}`}
                disabled={action.busy || unsaved}
                onConfirm={() => rollback(v.version, false)}
              >
                Roll back
              </Confirm>
            )}
          </li>
        ))}
      </ul>
      <h2>Compare</h2>
      <div className="toolbar">
        <label>
          From
          <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
            {options}
          </select>
        </label>
        <label>
          To
          <select value={to} onChange={(e) => setTo(Number(e.target.value))}>
            {options}
          </select>
        </label>
      </div>
      <Compare key={`${from}-${to}`} promptId={promptId} from={from} to={to} />
    </div>
  );
}

interface Execution {
  id: string;
  promptVersion: number;
  model: string;
  status: string;
  startedAt: string;
  costUsdMicros: number | null;
}

export function Runs({ promptId }: { promptId: string }) {
  const list = useLoad<{ executions: Execution[] }>(`/prompts/${promptId}/executions`);
  if (list.error) return <ErrorNote error={list.error} retry={list.reload} />;
  if (!list.data) return <p className="loading">Loading…</p>;
  if (!list.data.executions.length) return <p>This prompt has not been run yet.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Started</th>
            <th>Version</th>
            <th>Model</th>
            <th>Status</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {list.data.executions.map((e) => (
            <tr key={e.id}>
              <td>{when(e.startedAt)}</td>
              <td>v{e.promptVersion}</td>
              <td>{e.model}</td>
              <td>{e.status}</td>
              <td>{e.costUsdMicros == null ? '–' : usd(e.costUsdMicros)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
