import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  type Collection,
  type FieldInput as FieldDef,
  type FieldOptions,
  type FieldType,
  fieldSchema,
  fieldTypes,
  type StatusInput,
  statusSchema,
} from '../../../shared/collections';
import { api } from '../../api';
import { useUnsavedWarning } from '../../discard';
import { ReprocessPanel } from '../rules/Reprocess';
import { toKey } from './ListPage';
import { ConfirmButton, ErrorNote, errorText, Loadable, move, useLoad } from './util';

type Detail = Collection & { extractionSchema: unknown };
type SubField = NonNullable<FieldOptions['fields']>[number];
interface Draft {
  uid: number;
  saved: boolean;
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: FieldOptions;
}

let uid = 0;
const lines = (list: string[] | undefined) => (list ?? []).join('\n');

export function SettingsPage() {
  const { slug = '' } = useParams();
  const load = useLoad<Detail>(`/collections/${encodeURIComponent(slug)}`);
  return (
    <>
      {load.error && !load.data && (
        <>
          <p>
            <Link to="/collections">← Collections</Link>
          </p>
          <h1>Collection not available</h1>
        </>
      )}
      <Loadable load={load}>{(c) => <Settings key={c.id} collection={c} reload={load.reload} />}</Loadable>
    </>
  );
}

/** Runs a save and reports the outcome next to its button. */
function useSave() {
  const [state, setState] = useState({ error: '', done: '' });
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setState({ error: '', done: '' });
    setBusy(true);
    try {
      await action();
      setState({ error: '', done: 'Saved' });
    } catch (e) {
      setState({ error: errorText(e), done: '' });
    } finally {
      setBusy(false);
    }
  };
  return {
    run,
    busy,
    status: (
      <>
        <ErrorNote error={state.error} />
        <p role="status">{state.done}</p>
      </>
    ),
  };
}

function General({ collection, reload }: { collection: Detail; reload: () => void }) {
  const [name, setName] = useState(collection.name);
  const [description, setDescription] = useState(collection.description ?? '');
  const [instructions, setInstructions] = useState(collection.extractionInstructions ?? '');
  const [dedupe, setDedupe] = useState(collection.dedupeKeyFields);
  const markSaved = useUnsavedWarning([name, description, instructions, dedupe]);
  const save = useSave();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(async () => {
          await api(`/collections/${collection.id}`, 'PATCH', {
            name,
            description: description || null,
            extractionInstructions: instructions || null,
            dedupeKeyFields: dedupe,
          });
          markSaved();
          reload();
        });
      }}
    >
      <h2>General and extraction</h2>
      <label>
        Name
        <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Description
        <textarea rows={2} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label>
        Extraction instructions
        <textarea rows={8} maxLength={20000} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </label>
      <details>
        <summary>Generated extraction schema (from saved fields)</summary>
        <pre>{JSON.stringify(collection.extractionSchema, null, 2)}</pre>
      </details>
      <fieldset className="checks">
        <legend>Duplicate detection fields (title is used when none are set or any is empty)</legend>
        {[...new Set([...collection.fields.map((f) => f.key), ...dedupe])].map((key) => (
          <label key={key} className="check">
            <input
              type="checkbox"
              checked={dedupe.includes(key)}
              onChange={(e) => setDedupe(e.target.checked ? [...dedupe, key] : dedupe.filter((k) => k !== key))}
            />
            {collection.fields.find((f) => f.key === key)?.label ?? key}
          </label>
        ))}
      </fieldset>
      {save.status}
      <button type="submit" disabled={save.busy}>
        Save
      </button>
    </form>
  );
}

function Order({ index, count, label, onMove, onRemove }: { index: number; count: number; label: string; onMove: (to: number) => void; onRemove: () => void }) {
  return (
    <div className="toolbar">
      <button type="button" aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => onMove(index - 1)}>
        ↑
      </button>
      <button type="button" aria-label={`Move ${label} down`} disabled={index === count - 1} onClick={() => onMove(index + 1)}>
        ↓
      </button>
      <ConfirmButton label="Remove" confirmLabel={`Remove ${label}`} onConfirm={onRemove} />
    </div>
  );
}

function TypeOptions({
  type,
  options,
  onChange,
  collections,
}: {
  type: FieldType;
  options: FieldOptions;
  onChange: (o: FieldOptions) => void;
  collections: { slug: string; name: string }[];
}) {
  if (type === 'enum' || type === 'multi_select')
    return (
      <label>
        Choices (one per line)
        <textarea rows={4} value={lines(options.values)} onChange={(e) => onChange({ ...options, values: e.target.value.split('\n') })} />
      </label>
    );
  if (type === 'money')
    return (
      <>
        <label>
          Allowed currencies (3 letters, space separated; empty allows any)
          <input
            value={(options.currencies ?? []).join(' ')}
            onChange={(e) => onChange({ ...options, currencies: e.target.value.toUpperCase().split(/[ ,]/) })}
          />
        </label>
        <label>
          Default currency
          <input
            maxLength={3}
            value={options.defaultCurrency ?? ''}
            onChange={(e) => onChange({ ...options, defaultCurrency: e.target.value.toUpperCase() || undefined })}
          />
        </label>
      </>
    );
  if (type === 'reference')
    return (
      <label>
        Referenced collection
        <select value={options.collection ?? ''} onChange={(e) => onChange({ ...options, collection: e.target.value || undefined })}>
          <option value="">Any collection</option>
          {collections.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
    );
  if (type === 'list') return <ListOptions options={options} onChange={onChange} collections={collections} />;
  return null;
}

/** Sub-fields have no id, so one is kept beside each: an open Remove confirmation then moves with its row. */
function ListOptions({
  options,
  onChange,
  collections,
}: {
  options: FieldOptions;
  onChange: (o: FieldOptions) => void;
  collections: { slug: string; name: string }[];
}) {
  const subs = options.fields ?? [];
  const [ids, setIds] = useState(() => subs.map(() => ++uid));
  const set = (i: number, patch: Partial<SubField>) => onChange({ ...options, fields: subs.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <div className="records">
      {subs.map((sub, i) => (
        <fieldset key={ids[i]}>
          <legend>Entry field {i + 1}</legend>
          <label>
            Label
            <input
              value={sub.label}
              onChange={(e) => set(i, { label: e.target.value, ...(sub.key === toKey(sub.label) ? { key: toKey(e.target.value) } : {}) })}
            />
          </label>
          <label>
            Key
            <input spellCheck={false} value={sub.key} onChange={(e) => set(i, { key: e.target.value })} />
          </label>
          <label>
            Type
            <select value={sub.type} onChange={(e) => set(i, { type: e.target.value as SubField['type'], options: {} })}>
              {fieldTypes
                .filter((t) => t !== 'list' && t !== 'reference')
                .map((t) => (
                  <option key={t}>{t}</option>
                ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={sub.required} onChange={(e) => set(i, { required: e.target.checked })} />
            Required
          </label>
          <TypeOptions type={sub.type} options={sub.options ?? {}} onChange={(o) => set(i, { options: o })} collections={collections} />
          <Order
            index={i}
            count={subs.length}
            label={sub.label || 'entry field'}
            onMove={(to) => {
              setIds(move(ids, i, to));
              onChange({ ...options, fields: move(subs, i, to) });
            }}
            onRemove={() => {
              setIds(ids.filter((_, j) => j !== i));
              onChange({ ...options, fields: subs.filter((_, j) => j !== i) });
            }}
          />
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() => {
          setIds([...ids, ++uid]);
          onChange({ ...options, fields: [...subs, { key: '', label: '', type: 'text', required: false }] });
        }}
      >
        Add entry field
      </button>
    </div>
  );
}

const cleanOptions = (o: FieldOptions): FieldOptions => ({
  ...o,
  ...(o.values ? { values: o.values.map((v) => v.trim()).filter(Boolean) } : {}),
  ...(o.currencies ? { currencies: o.currencies.filter(Boolean) } : {}),
  ...(o.fields ? { fields: o.fields.map((f) => ({ ...f, options: f.options ? cleanOptions(f.options) : undefined })) } : {}),
});

function Fields({ collection, reload }: { collection: Detail; reload: () => void }) {
  const collections = useLoad<{ collections: { slug: string; name: string }[] }>('/collections');
  const [fields, setFields] = useState<Draft[]>(() =>
    collection.fields.map((f) => ({ uid: ++uid, saved: true, key: f.key, label: f.label, type: f.type, required: f.required, options: f.options ?? {} })),
  );
  const markSaved = useUnsavedWarning(fields.map(({ uid: _, saved: __, ...f }) => f));
  const save = useSave();
  const set = (i: number, patch: Partial<Draft>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(async () => {
          const next: FieldDef[] = fields.map((f) => {
            const parsed = fieldSchema.safeParse({ key: f.key, label: f.label, type: f.type, required: f.required, options: cleanOptions(f.options) });
            if (!parsed.success)
              throw new Error(`${f.label || f.key || 'Field'}: ${parsed.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
            return parsed.data;
          });
          await api(`/collections/${collection.id}/fields`, 'PUT', { fields: next });
          setFields((all) => all.map((f) => ({ ...f, saved: true })));
          markSaved();
          reload();
        });
      }}
    >
      <h2>Fields</h2>
      <p>A saved field's key and type cannot change. Removing a field keeps stored values but hides them.</p>
      {fields.map((f, i) => (
        <fieldset key={f.uid}>
          <legend>{f.label || `Field ${i + 1}`}</legend>
          <label>
            Label
            <input
              required
              value={f.label}
              onChange={(e) => set(i, { label: e.target.value, ...(!f.saved && f.key === toKey(f.label) ? { key: toKey(e.target.value) } : {}) })}
            />
          </label>
          <label>
            Key
            <input required disabled={f.saved} spellCheck={false} value={f.key} onChange={(e) => set(i, { key: e.target.value })} />
          </label>
          <label>
            Type
            <select disabled={f.saved} value={f.type} onChange={(e) => set(i, { type: e.target.value as FieldType, options: {} })}>
              {fieldTypes.map((t) => (
                <option key={t} value={t}>
                  {t.replace('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={f.required} onChange={(e) => set(i, { required: e.target.checked })} />
            Required
          </label>
          <TypeOptions type={f.type} options={f.options} onChange={(options) => set(i, { options })} collections={collections.data?.collections ?? []} />
          <Order
            index={i}
            count={fields.length}
            label={f.label || 'field'}
            onMove={(to) => setFields(move(fields, i, to))}
            onRemove={() => setFields(fields.filter((_, j) => j !== i))}
          />
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() => setFields([...fields, { uid: ++uid, saved: false, key: '', label: '', type: 'text', required: false, options: {} }])}
      >
        Add field
      </button>
      {save.status}
      <button type="submit" disabled={save.busy}>
        Save fields
      </button>
    </form>
  );
}

function Statuses({ collection, reload }: { collection: Detail; reload: () => void }) {
  const [statuses, setStatuses] = useState(() =>
    collection.statuses.map((s) => ({ uid: ++uid, saved: true, key: s.key, label: s.label, isTerminal: s.isTerminal })),
  );
  const markSaved = useUnsavedWarning(statuses.map(({ uid: _, saved: __, ...s }) => s));
  const save = useSave();
  const set = (i: number, patch: Partial<(typeof statuses)[number]>) => setStatuses(statuses.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(async () => {
          const next: StatusInput[] = statuses.map((s) => statusSchema.parse({ key: s.key, label: s.label, isTerminal: s.isTerminal }));
          await api(`/collections/${collection.id}/statuses`, 'PUT', { statuses: next });
          setStatuses((all) => all.map((s) => ({ ...s, saved: true })));
          markSaved();
          reload();
        });
      }}
    >
      <h2>Statuses</h2>
      <p>The first status is given to new items.</p>
      {statuses.map((s, i) => (
        <fieldset key={s.uid}>
          <legend>{s.label || `Status ${i + 1}`}</legend>
          <label>
            Label
            <input
              required
              value={s.label}
              onChange={(e) => set(i, { label: e.target.value, ...(!s.saved && s.key === toKey(s.label) ? { key: toKey(e.target.value) } : {}) })}
            />
          </label>
          <label>
            Key
            <input
              required
              disabled={s.saved}
              pattern="[a-z][a-z0-9_]{0,59}"
              title="Lowercase letters, digits and _, starting with a letter"
              spellCheck={false}
              value={s.key}
              onChange={(e) => set(i, { key: e.target.value })}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={s.isTerminal} onChange={(e) => set(i, { isTerminal: e.target.checked })} />
            Final status
          </label>
          <Order
            index={i}
            count={statuses.length}
            label={s.label || 'status'}
            onMove={(to) => setStatuses(move(statuses, i, to))}
            onRemove={() => setStatuses(statuses.filter((_, j) => j !== i))}
          />
        </fieldset>
      ))}
      <button type="button" onClick={() => setStatuses([...statuses, { uid: ++uid, saved: false, key: '', label: '', isTerminal: false }])}>
        Add status
      </button>
      {save.status}
      <button type="submit" disabled={save.busy}>
        Save statuses
      </button>
    </form>
  );
}

function Rules({ collection }: { collection: Detail }) {
  const linked = useLoad<{ rules: { id: string }[] }>(`/collections/${collection.id}/rules`);
  const all = useLoad<{ rules: { id: string; name: string; enabled: boolean }[] }>('/rules');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [version, setVersion] = useState(0);
  const save = useSave();
  const ids = chosen ?? linked.data?.rules.map((r) => r.id) ?? [];
  return (
    <>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save.run(async () => {
            await api(`/collections/${collection.id}/rules`, 'PUT', { ruleIds: ids });
            setVersion((v) => v + 1);
          });
        }}
      >
        <h2>Associated rules</h2>
        <ErrorNote error={linked.error || all.error} />
        {all.data?.rules.length === 0 && (
          <p>
            No rules yet. <Link to="/rules/new">Create a rule</Link>
          </p>
        )}
        {all.data?.rules.map((r) => (
          <label key={r.id} className="check">
            <input
              type="checkbox"
              disabled={!linked.data}
              checked={ids.includes(r.id)}
              onChange={(e) => setChosen(e.target.checked ? [...ids, r.id] : ids.filter((x) => x !== r.id))}
            />
            <span>
              <Link to={`/rules/${r.id}`}>{r.name}</Link>
              {!r.enabled && ' (disabled)'}
            </span>
          </label>
        ))}
        {save.status}
        <button type="submit" disabled={!linked.data}>
          Save rules
        </button>
      </form>
      <h2>Reprocess past conversations</h2>
      <p>Runs the saved associated rules again. Existing items are updated through duplicate detection, not copied.</p>
      <ReprocessPanel key={version} url={`/collections/${collection.id}/reprocess`} />
    </>
  );
}

function Settings({ collection, reload }: { collection: Detail; reload: () => void }) {
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const base = `/api/collections/${collection.id}/export`;
  return (
    <>
      <p>
        <Link to={`/collections/${collection.slug}`}>← {collection.name}</Link>
      </p>
      <h1>Collection settings</h1>
      <div className="narrow">
        <General collection={collection} reload={reload} />
        <Fields collection={collection} reload={reload} />
        <Statuses collection={collection} reload={reload} />
        <Rules collection={collection} />
        <h2>Export</h2>
        <div className="toolbar">
          <a className="button" href={`${base}?format=csv`} download>
            Export CSV
          </a>
          <a className="button" href={`${base}?format=json`} download>
            Export JSON
          </a>
        </div>
        <h2>Delete collection</h2>
        <p>Deletes every item and disables its associated rules.</p>
        <ConfirmButton
          label="Delete collection"
          confirmLabel={`Permanently delete ${collection.name}`}
          onConfirm={() =>
            void api(`/collections/${collection.id}`, 'DELETE').then(
              () => navigate('/collections'),
              (e) => setError(errorText(e)),
            )
          }
        />
        <ErrorNote error={error} />
      </div>
    </>
  );
}
