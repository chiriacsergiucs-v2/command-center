import { type ChangeEvent, type DragEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { type ParsedSessionExport, sessionExportSchema } from '../../../shared/session-export';
import { api } from '../../api';
import { plural } from '../../format';
import { ErrorNotice, errorText } from './shared';

interface Entry {
  name: string;
  raw?: unknown;
  data?: ParsedSessionExport;
  problem?: string;
  result?: { ok: boolean; text: string; sessionId?: string };
}

/** A file holds one session-export/v1 document, or an array of them. */
async function read(file: File): Promise<Entry[]> {
  let json: unknown;
  try {
    json = JSON.parse(await file.text());
  } catch {
    return [{ name: file.name, problem: 'Not valid JSON' }];
  }
  const documents: unknown[] = Array.isArray(json) ? json : [json];
  if (documents.length === 0) return [{ name: file.name, problem: 'File contains no sessions' }];
  return documents.map((raw, i) => {
    const name = Array.isArray(json) ? `${file.name} [${i + 1}]` : file.name;
    const parsed = sessionExportSchema.safeParse(raw);
    if (parsed.success) return { name, raw, data: parsed.data };
    const problem = parsed.error.issues
      .slice(0, 3)
      .map((x) => `${x.path.join('.') || 'document'}: ${x.message}`)
      .join('; ');
    return { name, problem };
  });
}

export function SessionImport() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load(files: File[]) {
    if (busy) return;
    setError('');
    try {
      setEntries((await Promise.all(files.map(read))).flat());
    } catch (e) {
      setError(errorText(e));
    }
  }

  const pending = entries.filter((e) => e.data && !e.result?.ok);

  async function confirm() {
    setBusy(true);
    for (const entry of pending) {
      let result: Entry['result'];
      try {
        const body = await api<{ session_id: string; outcome: 'created' | 'noop'; message_count: number }>('/import', 'POST', entry.raw);
        result = {
          ok: true,
          sessionId: body.session_id,
          text: body.outcome === 'noop' ? 'Already up to date' : `Imported ${plural(body.message_count, 'message')}`,
        };
      } catch (e) {
        result = { ok: false, text: errorText(e) };
      }
      setEntries((list) => list.map((x) => (x === entry ? { ...x, result } : x)));
    }
    setBusy(false);
  }

  return (
    <div className="stack">
      <Link to="/sessions">← All sessions</Link>
      <h1>Import sessions</h1>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag and drop is an extra; the file input inside is the keyboard way */}
      <div
        className="card"
        onDragOver={(e: DragEvent) => e.preventDefault()}
        onDrop={(e: DragEvent) => {
          e.preventDefault();
          void load([...e.dataTransfer.files]);
        }}
      >
        <label>
          JSON files (session-export/v1) — choose or drop them here
          <input
            type="file"
            accept=".json,application/json"
            multiple
            disabled={busy}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              void load(files);
            }}
          />
        </label>
      </div>
      {error && <ErrorNotice message={error} />}
      {entries.length === 0 ? (
        <p className="muted">No file selected.</p>
      ) : (
        <>
          <ul className="plain-list" aria-live="polite">
            {entries.map((entry, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
              <li key={i} className="card wrap">
                <strong>{entry.data ? (entry.data.session.title ?? entry.data.session.external_id) : entry.name}</strong>
                {entry.data && (
                  <div className="muted">
                    {entry.name} · {entry.data.source.id} · revision {entry.data.session.revision} · {plural(entry.data.messages.length, 'message')}
                  </div>
                )}
                {entry.problem && <div className="error">{entry.problem}</div>}
                {entry.result && (
                  <div className={entry.result.ok ? undefined : 'error'}>
                    {entry.result.text}
                    {entry.result.sessionId && (
                      <>
                        {' '}
                        — <Link to={`/sessions/${entry.result.sessionId}`}>Open</Link>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div>
            <button type="button" className="primary" disabled={busy || pending.length === 0} onClick={() => void confirm()}>
              {busy ? 'Importing…' : `Import ${pending.length} session${pending.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
