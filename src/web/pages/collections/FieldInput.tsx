import type { ReactNode } from 'react';
import type { FieldOptions, FieldType, Item } from '../../../shared/collections';
import { cutNotice } from '../../lists';
import { ErrorNote, useLoad } from './util';

export interface FieldLike {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: FieldOptions | null;
}

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

export function formatValue(value: unknown): string {
  if (isEmpty(value)) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(formatValue).join(typeof value[0] === 'object' ? '; ' : ', ');
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if ('amount' in v) return `${String(v.amount)} ${String(v.currency ?? '')}`.trim();
    return Object.values(v).map(formatValue).filter(Boolean).join(' · ');
  }
  return String(value);
}

export function Value({ field, value }: { field: FieldLike; value: unknown }) {
  if (field.type === 'url' && typeof value === 'string' && /^https?:\/\//i.test(value)) {
    return (
      <a href={value} target="_blank" rel="noreferrer noopener">
        {value}
      </a>
    );
  }
  return <>{formatValue(value) || '—'}</>;
}

interface Props {
  field: FieldLike;
  value: unknown;
  onChange: (value: unknown) => void;
}

/** Renders its own label, so that a load error stays outside it. */
function Reference({ field, value, onChange, title }: Props & { title: string }) {
  const target = field.options?.collection;
  const items = useLoad<{ items: Item[]; total: number }>(target ? `/collections/${encodeURIComponent(target)}/items?limit=500&sort=title&dir=asc` : null);
  const current = typeof value === 'string' ? value : '';
  const cut = cutNotice(items.data);
  return (
    <div className="field">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: both branches are a control */}
      <label>
        {title}
        {target ? (
          <select value={current} onChange={(e) => onChange(e.target.value)}>
            <option value="">—</option>
            {current && !items.data?.items.some((i) => i.id === current) && <option value={current}>{current}</option>}
            {items.data?.items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
          </select>
        ) : (
          <input value={current} placeholder="Item ID" onChange={(e) => onChange(e.target.value)} />
        )}
      </label>
      {cut && <small>{cut}</small>}
      <ErrorNote error={items.error} onRetry={items.reload} />
    </div>
  );
}

function Money({ field, value, onChange }: Props) {
  const money = (value && typeof value === 'object' ? value : {}) as { amount?: number; currency?: string };
  const currencies = field.options?.currencies;
  const currency = money.currency ?? field.options?.defaultCurrency ?? '';
  const set = (amount: number | undefined, next: string) => onChange(amount === undefined && !next ? null : { amount, currency: next });
  return (
    <span className="money">
      <input
        type="number"
        min="0"
        step="any"
        aria-label={`${field.label} amount`}
        value={money.amount ?? ''}
        onChange={(e) => set(e.target.value === '' ? undefined : Number(e.target.value), currency)}
      />
      {currencies?.length ? (
        <select aria-label={`${field.label} currency`} value={currency} onChange={(e) => set(money.amount, e.target.value)}>
          <option value="">—</option>
          {currencies.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      ) : (
        <input
          aria-label={`${field.label} currency`}
          maxLength={3}
          size={4}
          value={currency}
          onChange={(e) => set(money.amount, e.target.value.toUpperCase())}
        />
      )}
    </span>
  );
}

function Records({ field, value, onChange }: Props) {
  const rows = (Array.isArray(value) ? value : []) as Record<string, unknown>[];
  const subs = field.options?.fields ?? [];
  return (
    <div className="records">
      {rows.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and every input in them is controlled by value
        <fieldset key={i}>
          <legend>
            {field.label} {i + 1}
          </legend>
          {subs.map((sub) => (
            <FieldInput key={sub.key} field={sub} value={row[sub.key]} onChange={(v) => onChange(rows.map((r, j) => (j === i ? { ...r, [sub.key]: v } : r)))} />
          ))}
          <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            Remove entry {i + 1}
          </button>
        </fieldset>
      ))}
      <button type="button" onClick={() => onChange([...rows, {}])}>
        Add entry to {field.label}
      </button>
    </div>
  );
}

/** Drops empty sub-values so optional record fields are not sent as blanks. */
export function cleanValue(field: FieldLike, value: unknown): unknown {
  if (field.type === 'money') return (value as { amount?: number } | null)?.amount === undefined ? null : value;
  if (field.type === 'list' && Array.isArray(value)) {
    return (value as Record<string, unknown>[]).map((row) =>
      Object.fromEntries(
        (field.options?.fields ?? []).flatMap((sub) => {
          const v = cleanValue(sub, row[sub.key]);
          return isEmpty(v) ? [] : [[sub.key, v]];
        }),
      ),
    );
  }
  return value ?? null;
}

export function FieldInput(props: Props) {
  const { field, value, onChange } = props;
  const title = `${field.label}${field.required ? ' (required)' : ''}`;
  const text = typeof value === 'string' ? value : '';
  if (field.type === 'list')
    return (
      <fieldset className="field">
        <legend>{title}</legend>
        <Records {...props} />
      </fieldset>
    );
  if (field.type === 'money')
    return (
      <fieldset className="field">
        <legend>{title}</legend>
        <Money {...props} />
      </fieldset>
    );
  if (field.type === 'multi_select') {
    const chosen = Array.isArray(value) ? (value as string[]) : [];
    return (
      <fieldset className="checks">
        <legend>{title}</legend>
        {field.options?.values?.map((v) => (
          <label key={v} className="check">
            <input type="checkbox" checked={chosen.includes(v)} onChange={(e) => onChange(e.target.checked ? [...chosen, v] : chosen.filter((c) => c !== v))} />
            {v}
          </label>
        ))}
      </fieldset>
    );
  }
  if (field.type === 'reference') return <Reference {...props} title={title} />;
  let control: ReactNode;
  if (field.type === 'long_text') control = <textarea rows={4} value={text} onChange={(e) => onChange(e.target.value)} />;
  else if (field.type === 'number')
    control = (
      <input
        type="number"
        step="any"
        value={typeof value === 'number' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      />
    );
  else if (field.type === 'boolean')
    control = (
      <select value={typeof value === 'boolean' ? String(value) : ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'true')}>
        <option value="">—</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  else if (field.type === 'enum')
    control = (
      <select value={text} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {field.options?.values?.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    );
  else
    control = (
      <input
        type={field.type === 'date' ? 'date' : field.type === 'url' ? 'url' : 'text'}
        value={field.type === 'date' ? text.slice(0, 10) : text}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: {control} is always an input, select or textarea
    <label>
      {title}
      {control}
    </label>
  );
}
