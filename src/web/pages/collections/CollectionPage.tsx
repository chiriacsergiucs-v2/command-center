import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { Collection, Item, ItemFilter } from '../../../shared/collections';
import { api } from '../../api';
import { Clamp } from '../../ui';
import { type FieldLike, formatValue, Value } from './FieldInput';
import { ItemDrawer } from './ItemDrawer';
import { ConfirmButton, ErrorNote, errorText, Loadable, useLoad } from './util';

type Layout = 'table' | 'cards' | 'list';
interface Config {
  filters: ItemFilter[];
  sort: string;
  dir: 'asc' | 'desc';
  groupBy?: string;
  columns?: string[];
}
interface View {
  id: string;
  name: string;
  layout: Layout;
  config: Partial<Config>;
}
interface Result {
  total: number;
  items: Item[];
  groups?: { key: string; items: Item[] }[];
}

const LIMIT = 100;
const defaults: Config = { filters: [], sort: 'updated_at', dir: 'desc' };
const ops: [ItemFilter['op'], string][] = [
  ['eq', 'is'],
  ['ne', 'is not'],
  ['contains', 'contains'],
  ['gt', '>'],
  ['gte', '≥'],
  ['lt', '<'],
  ['lte', '≤'],
  ['exists', 'has a value'],
  ['not_exists', 'is empty'],
];
const needsValue = (op: ItemFilter['op']) => op !== 'exists' && op !== 'not_exists';

export function CollectionPage() {
  const { slug = '' } = useParams();
  const collection = useLoad<Collection>(`/collections/${encodeURIComponent(slug)}`);
  return (
    <>
      {collection.error && !collection.data && (
        <>
          <p>
            <Link to="/collections">← Collections</Link>
          </p>
          <h1>Collection not available</h1>
        </>
      )}
      <Loadable load={collection}>{(c) => <Items key={c.id} collection={c} />}</Loadable>
    </>
  );
}

function useDebounced(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function Items({ collection }: { collection: Collection }) {
  const base = `/collections/${collection.id}`;
  const [params, setParams] = useSearchParams();
  const [layout, setLayout] = useState<Layout>('table');
  const [config, setConfig] = useState<Config>(defaults);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [reviewed, setReviewed] = useState('');
  const [offset, setOffset] = useState(0);
  const search = useDebounced(q, 250);
  const [viewId, setViewId] = useState('');
  const [viewName, setViewName] = useState('');
  const [error, setError] = useState('');
  const views = useLoad<{ views: View[] }>(`${base}/views`);

  const columns: FieldLike[] = config.columns
    ? collection.fields.filter((f) => config.columns!.includes(f.key))
    : collection.fields.filter((f) => f.type !== 'long_text').slice(0, 5);
  const names: [string, string][] = [
    ['title', 'Title'],
    ['status', 'Status'],
    ['reviewed', 'Reviewed'],
    ['created_at', 'Created'],
    ['updated_at', 'Updated'],
    ...collection.fields.map((f): [string, string] => [f.key, f.label]),
  ];

  const filters = config.filters
    .filter((f) => !needsValue(f.op) || (f.value !== '' && f.value !== undefined))
    .map((f) => {
      const type = f.field === 'reviewed' ? 'boolean' : collection.fields.find((x) => x.key === f.field)?.type;
      if (!needsValue(f.op)) return { field: f.field, op: f.op };
      const value = type === 'number' || type === 'money' ? Number(f.value) : type === 'boolean' ? String(f.value) === 'true' : f.value;
      return { ...f, value };
    });
  const query = new URLSearchParams({ sort: config.sort, dir: config.dir });
  if (filters.length) query.set('filters', JSON.stringify(filters));
  if (status) query.set('status', status);
  if (search) query.set('q', search);
  if (reviewed) query.set('reviewed', reviewed);
  const exportQuery = query.toString();
  if (config.groupBy) query.set('groupBy', config.groupBy);
  query.set('limit', String(LIMIT));
  query.set('offset', String(offset));
  const result = useLoad<Result>(`${base}/items?${query.toString()}`);
  // Deleting the last item of the last page leaves the offset past the end.
  const total = result.data?.total;
  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total) setOffset(Math.max(0, Math.floor((total - 1) / LIMIT) * LIMIT));
  }, [total, offset]);

  const change = (patch: Partial<Config>) => {
    setConfig((c) => ({ ...c, ...patch }));
    setOffset(0);
  };
  // The drawer remounts when it moves to another item, so what opened it is remembered here.
  const opener = useRef<HTMLElement | null>(null);
  const open = useCallback(
    (id: string | null) => {
      const active = document.activeElement as HTMLElement | null;
      if (id && !active?.closest('dialog')) opener.current = active;
      setParams(
        (p) => {
          if (id) p.set('item', id);
          else p.delete('item');
          return p;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const itemId = params.get('item');

  function applyView(id: string) {
    setViewId(id);
    const view = views.data?.views.find((v) => v.id === id);
    setViewName(view?.name ?? '');
    if (view) setLayout(view.layout);
    setConfig({ ...defaults, ...view?.config });
    setOffset(0);
  }
  async function viewAction(method: 'POST' | 'PUT' | 'DELETE') {
    setError('');
    try {
      const url = method === 'POST' ? `${base}/views` : `${base}/views/${viewId}`;
      const saved = await api<{ id?: string }>(url, method, method === 'DELETE' ? undefined : { name: viewName, layout, config: { ...config, filters } });
      setViewId(method === 'DELETE' ? '' : (saved.id ?? ''));
      if (method === 'DELETE') setViewName('');
      views.reload();
    } catch (e) {
      setError(errorText(e));
    }
  }

  /** The key is one value, or one entry of a list or multi-select; only booleans and list entries need words. */
  const groupLabel = (first: Item, key: string) => {
    const stored = first.data[config.groupBy!];
    if (typeof stored === 'boolean') return stored ? 'Yes' : 'No';
    const isList = collection.fields.find((f) => f.key === config.groupBy)?.type === 'list';
    return isList ? formatValue(JSON.parse(key)) || key : key;
  };
  const statusLabel = (key: string | null) => collection.statuses.find((s) => s.key === key)?.label ?? key ?? '';
  const titleButton = (item: Item) => (
    <button type="button" className="link item-title" onClick={() => open(item.id)}>
      {item.title}
    </button>
  );
  const badges = (item: Item) => (
    <>
      {item.status && <span className="badge">{statusLabel(item.status)}</span>}
      {!item.reviewed && <span className="badge warn">Unreviewed</span>}
    </>
  );

  function render(items: Item[], grouped = false) {
    const CardHeading = grouped ? 'h3' : 'h2';
    if (layout === 'table')
      return (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Status</th>
                {columns.map((f) => (
                  <th key={f.key}>{f.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    {titleButton(item)}
                    {!item.reviewed && <span className="badge warn">Unreviewed</span>}
                  </td>
                  <td>{statusLabel(item.status)}</td>
                  {columns.map((f) => (
                    <td key={f.key}>
                      <Value field={f} value={item.data[f.key]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    if (layout === 'cards')
      return (
        <div className="cards">
          {items.map((item) => (
            <article className="card" key={item.id}>
              <CardHeading>{titleButton(item)}</CardHeading>
              {badges(item)}
              <dl>
                {columns
                  .filter((f) => formatValue(item.data[f.key]))
                  .map((f) => (
                    <div key={f.key}>
                      <dt>{f.label}</dt>
                      <dd>
                        <Value field={f} value={item.data[f.key]} />
                      </dd>
                    </div>
                  ))}
              </dl>
            </article>
          ))}
        </div>
      );
    return (
      <ul className="plain">
        {items.map((item) => (
          <li key={item.id} className="row">
            {titleButton(item)} {badges(item)}
            <small>
              {columns
                .map((f) => formatValue(item.data[f.key]))
                .filter(Boolean)
                .join(' · ')}
            </small>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <p>
        <Link to="/collections">← Collections</Link>
      </p>
      <Clamp as="h1" lines={3}>
        {collection.name}
      </Clamp>
      {collection.description && (
        <Clamp as="p" lines={3}>
          {collection.description}
        </Clamp>
      )}
      <div className="toolbar">
        <button type="button" className="primary" onClick={() => open('new')}>
          New item
        </button>
        <Link className="button" to={`/collections/${collection.slug}/settings`}>
          Settings
        </Link>
        <a className="button" href={`/api${base}/export?format=csv&${exportQuery}`} download>
          Export CSV
        </a>
        <a className="button" href={`/api${base}/export?format=json&${exportQuery}`} download>
          Export JSON
        </a>
      </div>
      {collection.statuses.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: a labelled group of buttons; <fieldset> is for form fields and brings border and sizing styles
        <div className="toolbar tabs" role="group" aria-label="Filter by status">
          {[{ key: '', label: 'All' }, ...collection.statuses].map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={status === s.key}
              onClick={() => {
                setStatus(s.key);
                setOffset(0);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      <div className="toolbar">
        {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of buttons; <fieldset> is for form fields and brings border and sizing styles */}
        <div className="toolbar tabs" role="group" aria-label="Layout">
          {(['table', 'cards', 'list'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={layout === l} onClick={() => setLayout(l)}>
              {l[0]!.toUpperCase() + l.slice(1)}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="Search items"
          placeholder="Search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOffset(0);
          }}
        />
        <select
          aria-label="Review state"
          value={reviewed}
          onChange={(e) => {
            setReviewed(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">Any review state</option>
          <option value="false">Unreviewed</option>
          <option value="true">Reviewed</option>
        </select>
        <label className="inline">
          Sort
          <select value={config.sort} onChange={(e) => change({ sort: e.target.value })}>
            {names.map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => change({ dir: config.dir === 'asc' ? 'desc' : 'asc' })}>
          Sort: {config.dir === 'asc' ? 'ascending' : 'descending'}
        </button>
        <label className="inline">
          Group by
          <select value={config.groupBy ?? ''} onChange={(e) => change({ groupBy: e.target.value || undefined })}>
            <option value="">None</option>
            {names
              .filter(([k]) => k !== 'title')
              .map(([k, n]) => (
                <option key={k} value={k}>
                  {n}
                </option>
              ))}
          </select>
        </label>
      </div>
      <details>
        <summary>Filters ({config.filters.length}), columns and saved views</summary>
        <div className="stack panel">
          {config.filters.map((f, i) => {
            const set = (patch: Partial<ItemFilter>) => change({ filters: config.filters.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            const field = collection.fields.find((x) => x.key === f.field);
            const choices: [string, string][] | null =
              f.field === 'status'
                ? collection.statuses.map((s) => [s.key, s.label])
                : f.field === 'reviewed' || field?.type === 'boolean'
                  ? [
                      ['true', 'Yes'],
                      ['false', 'No'],
                    ]
                  : field?.type === 'enum'
                    ? (field.options?.values ?? []).map((v) => [v, v])
                    : null;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and every input in them is controlled by value
              <div className="toolbar" key={i}>
                <select aria-label={`Filter ${i + 1} field`} value={f.field} onChange={(e) => set({ field: e.target.value, value: '' })}>
                  {names.map(([k, n]) => (
                    <option key={k} value={k}>
                      {n}
                    </option>
                  ))}
                </select>
                <select aria-label={`Filter ${i + 1} operator`} value={f.op} onChange={(e) => set({ op: e.target.value as ItemFilter['op'] })}>
                  {ops.map(([k, n]) => (
                    <option key={k} value={k}>
                      {n}
                    </option>
                  ))}
                </select>
                {needsValue(f.op) &&
                  (choices ? (
                    <select aria-label={`Filter ${i + 1} value`} value={String(f.value ?? '')} onChange={(e) => set({ value: e.target.value })}>
                      <option value="">Choose…</option>
                      {choices.map(([k, n]) => (
                        <option key={k} value={k}>
                          {n}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      aria-label={`Filter ${i + 1} value`}
                      type={field?.type === 'date' ? 'date' : field?.type === 'number' || field?.type === 'money' ? 'number' : 'text'}
                      value={String(f.value ?? '')}
                      onChange={(e) => set({ value: e.target.value })}
                    />
                  ))}
                <button type="button" aria-label={`Remove filter ${i + 1}`} onClick={() => change({ filters: config.filters.filter((_, j) => j !== i) })}>
                  Remove filter
                </button>
              </div>
            );
          })}
          <div>
            <button type="button" onClick={() => change({ filters: [...config.filters, { field: 'title', op: 'contains', value: '' }] })}>
              Add filter
            </button>
          </div>
          <fieldset className="checks">
            <legend>Columns</legend>
            {collection.fields.map((f) => (
              <label key={f.key} className="check">
                <input
                  type="checkbox"
                  checked={columns.some((c) => c.key === f.key)}
                  onChange={(e) =>
                    change({
                      columns: collection.fields.filter((x) => (x.key === f.key ? e.target.checked : columns.some((c) => c.key === x.key))).map((x) => x.key),
                    })
                  }
                />
                {f.label}
              </label>
            ))}
          </fieldset>
          <div className="toolbar">
            <select aria-label="Saved view" value={viewId} onChange={(e) => applyView(e.target.value)}>
              <option value="">Default view</option>
              {views.data?.views.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <input aria-label="View name" placeholder="View name" maxLength={100} value={viewName} onChange={(e) => setViewName(e.target.value)} />
            <button type="button" disabled={!viewName.trim()} onClick={() => void viewAction('POST')}>
              Save as new view
            </button>
            {viewId && (
              <button type="button" disabled={!viewName.trim()} onClick={() => void viewAction('PUT')}>
                Update view
              </button>
            )}
            {viewId && <ConfirmButton label="Delete view" confirmLabel="Confirm delete view" onConfirm={() => void viewAction('DELETE')} />}
          </div>
          <ErrorNote error={error || views.error} />
        </div>
      </details>
      <Loadable load={result}>
        {(data) =>
          data.total === 0 ? (
            <p>
              {filters.length || status || search || reviewed ? 'No items match.' : 'No items yet.'}{' '}
              <button type="button" onClick={() => open('new')}>
                Add an item
              </button>
            </p>
          ) : (
            <>
              <p>
                {data.total} item{data.total === 1 ? '' : 's'}
                {config.groupBy && data.total > LIMIT ? ' (groups cover this page only)' : ''}
              </p>
              {data.groups
                ? data.groups.map((g) => (
                    <section key={g.key}>
                      <h2>
                        {g.key === '' ? 'No value' : config.groupBy === 'status' ? statusLabel(g.key) : groupLabel(g.items[0]!, g.key)} ({g.items.length})
                      </h2>
                      {render(g.items, true)}
                    </section>
                  ))
                : render(data.items)}
              {data.total > LIMIT && (
                <div className="toolbar">
                  <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>
                    Previous
                  </button>
                  <button type="button" disabled={offset + LIMIT >= data.total} onClick={() => setOffset(offset + LIMIT)}>
                    Next
                  </button>
                </div>
              )}
            </>
          )
        }
      </Loadable>
      {itemId && (
        <ItemDrawer
          key={itemId}
          collection={collection}
          itemId={itemId}
          onClose={() => {
            open(null);
            opener.current?.focus();
          }}
          onOpen={open}
          onChanged={result.reload}
        />
      )}
    </>
  );
}
