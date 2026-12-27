import { type ReactNode, useState } from 'react';
import type { Collection } from '../../../shared/collections';
import { MAX_CONDITION_DEPTH, metadataKeys, type Target } from '../../../shared/rules';
import { canNest, depth, group, isGroup, leaf, makeTarget, type Node, operatorsFor, targetKinds } from './model';
import { SortableList } from './Sortable';

interface Props {
  node: Node;
  level: number;
  collections: Collection[];
  onChange: (node: Node) => void;
  onRemove?: () => void;
  controls?: ReactNode;
}

function RegexTester({ pattern, caseSensitive }: { pattern: string; caseSensitive: boolean }) {
  const [sample, setSample] = useState('');
  let result = '';
  try {
    const regex = new RegExp(pattern, caseSensitive ? 'u' : 'iu');
    if (pattern && sample) result = regex.test(sample) ? 'Matches' : 'No match';
  } catch {
    result = 'Invalid regular expression';
  }
  return (
    <div className="stack">
      <label>
        Test text
        <input maxLength={2000} value={sample} onChange={(e) => setSample(e.target.value)} />
      </label>
      <span role="status">{result}</span>
    </div>
  );
}

function Leaf({ node, collections, onChange }: Pick<Props, 'node' | 'collections' | 'onChange'>) {
  const operators = operatorsFor(node.target, collections);
  const current = `${node.type}:${node.type === 'semantic' ? 'semantic' : node.operator}`;

  /** Keeps the operator when the new target allows it, else takes the first allowed one. */
  function setTarget(target: Target) {
    const allowed = operatorsFor(target, collections);
    const op = allowed.find((o) => o.id === current) ?? allowed[0]!;
    onChange({ ...node, target, type: op.type, operator: op.operator, ...(op.type === node.type ? {} : { value: '' }) });
  }
  const t = node.target;
  const fields = t.kind === 'field' ? (collections.find((c) => c.slug === t.collection)?.fields ?? []) : [];

  return (
    <div className="leaf">
      <label>
        Target
        <select value={t.kind} onChange={(e) => setTarget(makeTarget(e.target.value as Target['kind'], collections))}>
          {targetKinds.map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
      </label>
      {t.kind === 'metadata' && (
        <label>
          Property
          <select value={t.key} onChange={(e) => setTarget({ kind: 'metadata', key: e.target.value as (typeof metadataKeys)[number] })}>
            {metadataKeys.map((k) => (
              <option key={k} value={k}>
                {k.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
        </label>
      )}
      {t.kind === 'field' && (
        <>
          <label>
            Collection
            <select
              value={t.collection}
              onChange={(e) =>
                setTarget({ kind: 'field', collection: e.target.value, field: collections.find((c) => c.slug === e.target.value)?.fields[0]?.key ?? '' })
              }
            >
              {!collections.some((c) => c.slug === t.collection) && <option value={t.collection}>{t.collection || 'Choose…'}</option>}
              {collections.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Field
            <select value={t.field} onChange={(e) => setTarget({ ...t, field: e.target.value })}>
              {!fields.some((f) => f.key === t.field) && <option value={t.field}>{t.field || 'Choose…'}</option>}
              {fields.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <label>
        Operator
        <select
          value={current}
          onChange={(e) => {
            const op = operators.find((o) => o.id === e.target.value)!;
            const keep = op.type === node.type && op.type !== 'date';
            onChange({ ...node, type: op.type, operator: op.operator, ...(keep ? {} : { value: '' }) });
          }}
        >
          {!operators.some((o) => o.id === current) && <option value={current}>{node.operator}</option>}
          {operators.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {node.type === 'text' && (
        <>
          <label>
            Value
            <input maxLength={1000} value={node.value} onChange={(e) => onChange({ ...node, value: e.target.value })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={node.caseSensitive} onChange={(e) => onChange({ ...node, caseSensitive: e.target.checked })} />
            Case sensitive
          </label>
          {node.operator === 'regex' && <RegexTester pattern={node.value} caseSensitive={node.caseSensitive} />}
        </>
      )}
      {(node.type === 'number' || (node.type === 'date' && node.operator === 'within_days')) && (
        <label>
          {node.type === 'date' ? 'Days' : 'Number'}
          <input type="number" step="any" value={node.value} onChange={(e) => onChange({ ...node, value: e.target.value })} />
        </label>
      )}
      {node.type === 'date' && node.operator !== 'within_days' && (
        <label>
          Date
          <input type="date" value={node.value.slice(0, 10)} onChange={(e) => onChange({ ...node, value: e.target.value })} />
        </label>
      )}
      {node.type === 'semantic' && (
        <label className="wide">
          <span>
            Question for the model <span className="badge warn">AI</span>
          </span>
          <textarea
            rows={3}
            maxLength={4000}
            value={node.prompt}
            placeholder="Is this conversation about…?"
            onChange={(e) => onChange({ ...node, prompt: e.target.value })}
          />
        </label>
      )}
    </div>
  );
}

export function ConditionNode({ node, level, collections, onChange, onRemove, controls }: Props) {
  const height = depth(node);
  const name = isGroup(node) ? `${node.type.toUpperCase()} group` : 'condition';
  const not = node.type === 'not';
  const setChild = (index: number, child: Node) => onChange({ ...node, children: node.children.map((c, i) => (i === index ? child : c)) });
  const removeChild = (index: number) => {
    // NOT cannot be empty, so removing its child removes the NOT too.
    if (not && onRemove) onRemove();
    else onChange(not ? leaf() : { ...node, children: node.children.filter((_, i) => i !== index) });
  };
  const child = (c: Node, index: number, childControls?: ReactNode) => (
    <ConditionNode
      node={c}
      level={level + 1}
      collections={collections}
      controls={childControls}
      onChange={(next) => setChild(index, next)}
      onRemove={not || node.children.length > 1 ? () => removeChild(index) : undefined}
    />
  );

  return (
    // biome-ignore lint/a11y/useSemanticElements: a condition tree node with its own controls; <fieldset> would change its layout
    <div className="node" role="group" aria-label={`${name}, level ${level} of ${MAX_CONDITION_DEPTH}`}>
      <div className="node-head">
        {controls}
        {isGroup(node) && (
          <select
            aria-label="Group type"
            value={node.type}
            onChange={(e) => {
              const type = e.target.value as 'and' | 'or' | 'not';
              onChange(type === 'not' && node.children.length > 1 ? { ...node, type, children: [group('and', node.children)] } : { ...node, type });
            }}
          >
            <option value="and">AND (all)</option>
            <option value="or">OR (any)</option>
            <option value="not" disabled={node.children.length > 1 && !canNest(level, height)}>
              NOT
            </option>
          </select>
        )}
        <small>
          Level {level}/{MAX_CONDITION_DEPTH}
        </small>
        {!not && (
          <button type="button" disabled={!canNest(level, height)} onClick={() => onChange(group('not', [node]))}>
            Negate
          </button>
        )}
        <button type="button" disabled={!canNest(level, height)} onClick={() => onChange(group('and', [node]))}>
          Wrap in group
        </button>
        {isGroup(node) && node.children.length === 1 && (
          <button type="button" onClick={() => onChange(node.children[0]!)}>
            Unwrap
          </button>
        )}
        {onRemove && (
          <button type="button" onClick={onRemove}>
            Remove {name}
          </button>
        )}
      </div>
      {!isGroup(node) && <Leaf node={node} collections={collections} onChange={onChange} />}
      {not && node.children[0] && child(node.children[0], 0)}
      {(node.type === 'and' || node.type === 'or') && (
        <>
          <SortableList
            items={node.children}
            onChange={(children) => onChange({ ...node, children })}
            label={(c, i) => `${isGroup(c) ? 'group' : 'condition'} ${i + 1}`}
          >
            {child}
          </SortableList>
          <div className="toolbar">
            <button
              type="button"
              disabled={level >= MAX_CONDITION_DEPTH || node.children.length >= 50}
              onClick={() => onChange({ ...node, children: [...node.children, leaf()] })}
            >
              Add condition
            </button>
            <button
              type="button"
              disabled={level + 1 >= MAX_CONDITION_DEPTH || node.children.length >= 50}
              onClick={() => onChange({ ...node, children: [...node.children, group(node.type === 'and' ? 'or' : 'and')] })}
            >
              Add group
            </button>
          </div>
        </>
      )}
    </div>
  );
}
