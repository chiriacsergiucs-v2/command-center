import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Collection } from '../../../shared/collections';
import { api } from '../../api';
import { Clamp } from '../../ui';
import { ErrorNote, errorText, Loadable, useLoad } from './util';

interface Summary {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  itemCount: number;
  unreviewedCount: number;
}

export const toKey = (label: string, separator = '_'): string =>
  label
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, separator)
    .replace(separator === '_' ? /^[^a-z]+|_+$/g : /^-+|-+$/g, '')
    .slice(0, 60);

export function ListPage() {
  const list = useLoad<{ collections: Summary[] }>('/collections');
  const templates = useLoad<{ templates: { id: string; collection: { name: string; description?: string } }[] }>('/collections/templates');
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState<string | null>(null);
  const [template, setTemplate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const finalSlug = slug ?? toKey(name, '-');

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const made = template
        ? await api<Collection>('/collections/from-template', 'POST', {
            template,
            ...(name.trim() ? { name } : {}),
            ...(finalSlug ? { slug: finalSlug } : {}),
          })
        : await api<Collection>('/collections', 'POST', { name, slug: finalSlug });
      void navigate(`/collections/${made.slug}${template ? '' : '/settings'}`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Collections</h1>
      <Loadable load={list}>
        {({ collections }) =>
          collections.length === 0 ? (
            <p>No collections yet. Create one below.</p>
          ) : (
            <div className="cards">
              {collections.map((c) => (
                <article className="card" key={c.id}>
                  <Clamp as="h2" lines={2}>
                    <Link to={`/collections/${c.slug}`}>{c.name}</Link>
                  </Clamp>
                  <Clamp as="p" lines={3}>
                    {c.description}
                  </Clamp>
                  <p>
                    {c.itemCount} item{c.itemCount === 1 ? '' : 's'}
                    {c.unreviewedCount > 0 && <span className="badge warn">{c.unreviewedCount} unreviewed</span>}
                  </p>
                </article>
              ))}
            </div>
          )
        }
      </Loadable>
      <h2>Create a collection</h2>
      <form className="stack narrow" onSubmit={create}>
        <label>
          Start from
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            <option value="">Empty collection</option>
            {templates.data?.templates.map((t) => (
              <option key={t.id} value={t.id}>
                Template: {t.collection.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name{template && ' (optional)'}
          <input required={!template} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Short address (slug){template && ' (optional)'}
          <input
            required={!template}
            pattern="[a-z0-9][a-z0-9\-]{0,59}"
            title="Lowercase letters, digits and hyphens, starting with a letter or digit"
            value={finalSlug}
            spellCheck={false}
            onChange={(e) => setSlug(e.target.value)}
          />
        </label>
        <ErrorNote error={error || templates.error} />
        <button type="submit" disabled={busy}>
          Create
        </button>
      </form>
    </>
  );
}
