import { type FormEvent, useEffect, useState } from 'react';
import { type PublishField, publishFieldTypes } from '../../../shared/publish';
import { api } from '../../api';
import { useUnloadWarning } from '../../discard';
import { ErrorNotice, errorText, Skeleton, useLoad } from '../sessions/shared';

type Row = PublishField & { row: number };
let nextRow = 0;
const withRow = (field: PublishField): Row => ({ ...field, row: nextRow++ });
const toFields = (rows: Row[]): PublishField[] => rows.map(({ row: _row, ...field }) => field);

export function PublishFields() {
  const { data, error, reload } = useLoad<{ version: string; fields: PublishField[] }>('/publish-fields');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState('');

  const [stored, setStored] = useState('');
  useUnloadWarning(rows !== null && JSON.stringify(toFields(rows)) !== stored);

  useEffect(() => {
    if (!data) return;
    const loaded = data.fields.map(withRow);
    setRows(loaded);
    setStored(JSON.stringify(toFields(loaded)));
  }, [data]);

  const change = (row: number, patch: Partial<PublishField>) => {
    setMessage('');
    setRows((list) => list?.map((f) => (f.row === row ? { ...f, ...patch } : f)) ?? null);
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!rows) return;
    setBusy(true);
    setMessage('');
    setSaveError('');
    try {
      const fields = toFields(rows);
      await api('/publish-fields', 'PUT', { fields });
      setStored(JSON.stringify(fields));
      setMessage('Saved.');
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack" aria-labelledby="publish-fields-heading">
      <h2 id="publish-fields-heading">Publish fields</h2>
      <p className="muted">What a client has to fill in when it publishes a session.</p>
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!rows && !error && <Skeleton rows={3} />}
      {rows && (
        <form className="stack" onSubmit={(e) => void save(e)}>
          <ul className="plain-list">
            {rows.map((f, i) => (
              <li key={f.row} className="card stack" aria-label={`Field ${i + 1}`}>
                <div className="toolbar">
                  <label>
                    Key
                    <input
                      value={f.key}
                      required
                      maxLength={60}
                      pattern="[a-z][a-z0-9_]*"
                      title="Lowercase letters, digits and _, starting with a letter"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(e) => change(f.row, { key: e.target.value })}
                    />
                  </label>
                  <label>
                    Field label
                    <input value={f.label} required maxLength={100} onChange={(e) => change(f.row, { label: e.target.value })} />
                  </label>
                  <label>
                    Type
                    <select value={f.type} onChange={(e) => change(f.row, { type: e.target.value as PublishField['type'] })}>
                      {publishFieldTypes.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={f.required} onChange={(e) => change(f.row, { required: e.target.checked })} /> Required
                  </label>
                </div>
                <label>
                  Description
                  <input value={f.description} maxLength={500} onChange={(e) => change(f.row, { description: e.target.value })} />
                </label>
                <div>
                  <button
                    type="button"
                    aria-label={`Remove field ${f.label || i + 1}`}
                    onClick={() => {
                      setRows(rows.filter((x) => x.row !== f.row));
                      setMessage('');
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="notice">
            <button
              type="button"
              disabled={rows.length >= 40}
              onClick={() => {
                setRows([...rows, withRow({ key: '', label: '', type: 'text', required: false, description: '' })]);
                setMessage('');
              }}
            >
              Add field
            </button>
            <button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save fields'}
            </button>
            <span role="status" className="muted">
              {message}
            </span>
          </div>
          {saveError && <ErrorNotice message={saveError} />}
        </form>
      )}
    </section>
  );
}
