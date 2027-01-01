import { type ChangeEvent, type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { plural } from '../../format';
import { Clamp } from '../../ui';
import { Confirm, ErrorNote, useAction, useLoad, when } from './common';
import type { Detail, Prompt } from './types';

export const splitTags = (value: string) => [
  ...new Set(
    value
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  ),
];

export function Library() {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [favourite, setFavourite] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [imported, setImported] = useState('');
  const navigate = useNavigate();
  const [template, setTemplate] = useState('');
  const action = useAction();

  const query = new URLSearchParams();
  if (q.trim()) query.set('q', q);
  if (category) query.set('category', category);
  if (tag) query.set('tag', tag);
  if (favourite) query.set('favourite', 'true');
  if (templates) query.set('template', 'true');
  const list = useLoad<{ prompts: Prompt[] }>(`/prompts?${query}`);
  const facets = useLoad<{ categories: string[]; tags: string[] }>('/prompts/facets');
  const allTemplates = useLoad<{ prompts: Prompt[] }>('/prompts?template=true');
  const reload = () => {
    list.reload();
    facets.reload();
    allTemplates.reload();
  };

  const open = (d: Detail) => navigate(`/prompts/${d.prompt.id}`);
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get('title'));
    void action.run(async () => open(await api<Detail>('/prompts', 'POST', { title })));
  };
  const duplicate = (id: string, title?: string) => action.run(async () => open(await api<Detail>(`/prompts/${id}/duplicate`, 'POST', title ? { title } : {})));
  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImported('');
    await action.run(async () => {
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error('The file is not valid JSON');
      }
      const result = await api<{ ids: string[] }>('/prompts/import', 'POST', data);
      setImported(`Imported ${plural(result.ids.length, 'prompt')}.`);
      reload();
    });
    input.value = '';
  };

  return (
    <div className="ps">
      <h1>Prompts</h1>
      <form className="toolbar" onSubmit={create}>
        <input name="title" required maxLength={200} placeholder="New prompt title…" aria-label="New prompt title" />
        <button type="submit" disabled={action.busy}>
          Create
        </button>
        <select aria-label="New from template" disabled={action.busy} value={template} onChange={(e) => setTemplate(e.target.value)}>
          <option value="">New from template…</option>
          {allTemplates.data?.prompts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={action.busy || !template}
          onClick={() => {
            const t = allTemplates.data?.prompts.find((p) => p.id === template);
            if (t) void duplicate(t.id, t.title);
          }}
        >
          Create from template
        </button>
      </form>
      <div className="toolbar">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search prompts…" aria-label="Search prompts" />
        <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {facets.data?.categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">All tags</option>
          {facets.data?.tags.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <label className="ps-check">
          <input type="checkbox" checked={favourite} onChange={(e) => setFavourite(e.target.checked)} />
          Favourites
        </label>
        <label className="ps-check">
          <input type="checkbox" checked={templates} onChange={(e) => setTemplates(e.target.checked)} />
          Templates
        </label>
      </div>
      <div className="toolbar">
        <a className="ps-button" href={`/api/prompts/export${picked.length ? `?ids=${picked.join(',')}` : ''}`} download>
          Export {picked.length ? `selected (${picked.length})` : 'all'} as JSON
        </a>
        <label className="ps-check">
          Import JSON
          <input type="file" accept="application/json,.json" onChange={(e) => void importFile(e)} />
        </label>
      </div>
      <p role="status">{imported}</p>
      <ErrorNote error={action.error} />
      <ErrorNote error={list.error} retry={reload} />
      {!list.data && !list.error && <p className="loading">Loading…</p>}
      {list.data?.prompts.length === 0 && <p>No prompts {query.size ? 'match these filters.' : 'yet. Create one above.'}</p>}
      <ul className="cards ps-list">
        {list.data?.prompts.map((p) => (
          <li key={p.id} className="card">
            <div className="ps-head">
              <input
                type="checkbox"
                aria-label={`Select ${p.title} for export`}
                checked={picked.includes(p.id)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((x) => x !== p.id))}
              />
              <div className="ps-grow">
                <Clamp as="h2" lines={2}>
                  <Link to={`/prompts/${p.id}`}>{p.title}</Link>
                </Clamp>
              </div>
              <button
                type="button"
                aria-pressed={p.favourite}
                aria-label={`Favourite ${p.title}`}
                onClick={() =>
                  void action.run(async () => {
                    await api(`/prompts/${p.id}`, 'PATCH', { favourite: !p.favourite });
                    reload();
                  })
                }
              >
                {p.favourite ? '★' : '☆'}
              </button>
            </div>
            <p className="ps-muted">{[p.isTemplate ? 'Template' : null, p.category, `v${p.currentVersion}`, when(p.updatedAt)].filter(Boolean).join(' · ')}</p>
            {p.tags.length > 0 && (
              <p>
                {p.tags.map((t) => (
                  <button type="button" key={t} className="ps-tag" onClick={() => setTag(t)}>
                    {t}
                  </button>
                ))}
              </p>
            )}
            <div className="toolbar">
              <button disabled={action.busy} type="button" aria-label={`Duplicate ${p.title}`} onClick={() => void duplicate(p.id)}>
                Duplicate
              </button>
              <Confirm
                name={`Delete ${p.title}`}
                question={`Delete “${p.title}”?`}
                confirmLabel="Delete"
                onConfirm={() =>
                  void action.run(async () => {
                    await api(`/prompts/${p.id}`, 'DELETE');
                    setPicked((x) => x.filter((i) => i !== p.id));
                    reload();
                  })
                }
              >
                Delete
              </Confirm>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
