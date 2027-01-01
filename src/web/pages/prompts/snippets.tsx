import { type FormEvent, useEffect, useState } from 'react';
import { SNIPPET_KINDS, type SnippetKind, type Variable } from '../../../shared/prompts.js';
import { api } from '../../api';
import { useDiscardGuard, useKeepFocus } from '../../discard';
import { Clamp } from '../../ui';
import { Confirm, ErrorNote, label, useAction, useLoad, when } from './common';
import { VariableList } from './composer';
import type { Snippet } from './types';

interface Old {
  version: number;
  body: string;
  createdAt: string;
}

function History({ snippet, onRolledBack }: { snippet: Snippet; onRolledBack: (s: Snippet) => void }) {
  const list = useLoad<{ versions: Old[] }>(`/snippets/${snippet.id}/versions?at=${snippet.version}`);
  const action = useAction();
  return (
    <details>
      <summary>Versions (current v{snippet.version})</summary>
      <ErrorNote error={list.error ?? action.error} />
      <ul className="ps-list">
        {list.data?.versions.map((v) => (
          <li key={v.version} className="card">
            <strong>v{v.version}</strong> <span className="ps-muted">{when(v.createdAt)}</span>
            <pre className="ps-text">{v.body}</pre>
            {v.version !== snippet.version && (
              <Confirm
                question={`Roll back to v${v.version}? Unsaved changes are lost.`}
                confirmLabel="Roll back"
                onConfirm={() =>
                  void action.run(async () =>
                    onRolledBack((await api<{ snippet: Snippet }>(`/snippets/${snippet.id}/rollback`, 'POST', { version: v.version })).snippet),
                  )
                }
              >
                Roll back
              </Confirm>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Form({
  initial,
  onSaved,
  onClose,
  onDirty,
}: {
  initial: Snippet | null;
  onSaved: (s: Snippet | null) => void;
  onClose: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [kind, setKind] = useState<SnippetKind>(initial?.kind ?? 'instruction');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [parameters, setParameters] = useState<Variable[]>(initial?.parameters ?? []);
  const action = useAction();
  useKeepFocus(action.busy);
  const dirty =
    JSON.stringify([kind, title, body, parameters]) !==
    JSON.stringify([initial?.kind ?? 'instruction', initial?.title ?? '', initial?.body ?? '', initial?.parameters ?? []]);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const found = [...new Set([...body.matchAll(/\{\{\s*([A-Za-z_]\w{0,63})\s*\}\}/g)].map((m) => m[1]!))].filter((n) => !parameters.some((p) => p.name === n));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const data = { kind, title, body, parameters };
    void action.run(async () => {
      const result = initial
        ? await api<{ snippet: Snippet }>(`/snippets/${initial.id}`, 'PUT', data)
        : await api<{ snippet: Snippet }>('/snippets', 'POST', data);
      onSaved(result.snippet);
    });
  };
  return (
    <section className="card">
      <h2>{initial ? 'Edit snippet' : 'New snippet'}</h2>
      <form className="ps-form" onSubmit={submit} inert={action.busy}>
        <label>
          Kind
          <select value={kind} onChange={(e) => setKind(e.target.value as SnippetKind)}>
            {SNIPPET_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
        </label>
        <label>
          Text
          <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <h3>Parameters</h3>
        <VariableList variables={parameters} onChange={setParameters} />
        {found.length > 0 && (
          <div>
            <button type="button" onClick={() => setParameters([...parameters, ...found.map((name) => ({ name }))])}>
              Add from text: {found.join(', ')}
            </button>
          </div>
        )}
        <div className="toolbar">
          <button type="submit" disabled={action.busy}>
            Save
          </button>
          <button type="button" onClick={onClose}>
            Close
          </button>
          {initial && (
            <Confirm
              question={`Delete “${initial.title}”?`}
              confirmLabel="Delete"
              onConfirm={() =>
                void action.run(async () => {
                  await api(`/snippets/${initial.id}`, 'DELETE');
                  onSaved(null);
                })
              }
            >
              Delete
            </Confirm>
          )}
        </div>
        <ErrorNote error={action.error} />
      </form>
      {initial && <History snippet={initial} onRolledBack={onSaved} />}
    </section>
  );
}

export function SnippetsPage() {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [editing, setEditing] = useState<Snippet | 'new' | null>(null);
  const list = useLoad<{ snippets: Snippet[] }>(`/snippets?${new URLSearchParams({ q, kind })}`);
  const [dirty, setDirty] = useState(false);
  const discard = useDiscardGuard(dirty);
  const saved = (s: Snippet | null) => {
    setDirty(false);
    setEditing(s);
    list.reload();
  };
  return (
    <div className="ps">
      <h1>Snippets</h1>
      <div className="toolbar">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search snippets…" aria-label="Search snippets" />
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All kinds</option>
          {SNIPPET_KINDS.map((k) => (
            <option key={k} value={k}>
              {label(k)}
            </option>
          ))}
        </select>
        <button type="button" className="primary" onClick={() => discard.guard(() => setEditing('new'))}>
          New snippet
        </button>
      </div>
      {discard.prompt}
      {editing && (
        <Form
          key={editing === 'new' ? 'new' : `${editing.id}@${editing.version}`}
          initial={editing === 'new' ? null : editing}
          onSaved={saved}
          onDirty={setDirty}
          onClose={() =>
            discard.guard(() => {
              setDirty(false);
              setEditing(null);
            })
          }
        />
      )}
      <ErrorNote error={list.error} retry={list.reload} />
      {list.data?.snippets.length === 0 && <p>No snippets {q || kind ? 'match these filters.' : 'yet. Create your first one.'}</p>}
      <ul className="cards ps-list">
        {list.data?.snippets.map((s) => (
          <li key={s.id} className="card">
            <Clamp as="h2" lines={2}>
              {s.title}
            </Clamp>
            <p className="ps-muted">
              {label(s.kind)} · v{s.version}
              {s.parameters.length ? ` · ${s.parameters.map((p) => p.name).join(', ')}` : ''}
            </p>
            <pre className="ps-text ps-clip">{s.body}</pre>
            <button
              type="button"
              aria-label={`Edit ${s.title}`}
              onClick={() =>
                discard.guard(() => {
                  setEditing(s);
                  window.scrollTo(0, 0);
                })
              }
            >
              Edit
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
