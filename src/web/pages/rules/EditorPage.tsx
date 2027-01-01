import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Collection } from '../../../shared/collections';
import { type RuleDefinition, ruleSchema } from '../../../shared/rules';
import { ApiError, api } from '../../api';
import { useKeepFocus, useUnloadWarning } from '../../discard';
import { AiNotice, ConfirmButton, ErrorNote, errorText, useLoad } from '../collections/util';
import { Skeleton } from '../sessions/shared';
import { type ActionDraft, ActionsEditor, type Choices } from './ActionsEditor';
import { ConditionNode } from './ConditionBuilder';
import { RuleHistory } from './History';
import { group, modelCalls, type Node, needsAi, nextId, toCondition, toNode } from './model';
import { Preview } from './Preview';
import { ReprocessPanel } from './Reprocess';

type Rule = RuleDefinition & { id: string; version: number };
interface RuleList {
  rules: Rule[];
  aiAvailable: boolean;
}

export function EditorPage() {
  const { id } = useParams();
  const rule = useLoad<Rule>(id ? `/rules/${encodeURIComponent(id)}` : null);
  const rules = useLoad<RuleList>('/rules');
  const prompts = useLoad<{ prompts: { id: string; title: string }[] }>('/prompts');
  // Field targets and item actions need every collection's fields and statuses.
  const summaries = useLoad<{ collections: { id: string }[] }>('/collections');
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!summaries.data) return;
    let live = true;
    Promise.all(summaries.data.collections.map((c) => api<Collection>(`/collections/${c.id}`))).then(
      (all) => live && setCollections(all),
      (e: unknown) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [summaries.data]);
  const failed = rule.error || rules.error || summaries.error || error;
  if (failed)
    return (
      <>
        <p>
          <Link to="/rules">← Rules</Link>
        </p>
        <h1>Rule not available</h1>
        <ErrorNote
          error={failed}
          onRetry={() => {
            setError('');
            rule.reload();
            rules.reload();
            summaries.reload();
          }}
        />
      </>
    );
  if ((id && !rule.data) || !rules.data || !collections || (!prompts.data && !prompts.error)) return <Skeleton />;
  const choices: Choices = { collections, rules: rules.data.rules.filter((r) => r.id !== id), prompts: prompts.data?.prompts ?? [] };
  return <Editor key={id ?? 'new'} rule={id ? rule.data! : null} choices={choices} aiAvailable={rules.data.aiAvailable} />;
}

interface Draft {
  name: string;
  scope: RuleDefinition['scope'];
  enabled: boolean;
  condition: Node;
  actions: ActionDraft[];
}

const fromRule = (rule: Rule | null): Draft => ({
  name: rule?.name ?? '',
  scope: rule?.scope ?? 'any',
  enabled: rule?.enabled ?? true,
  condition: rule ? toNode(rule.condition) : group('and'),
  actions: rule?.actions.map((action) => ({ id: nextId(), action })) ?? [],
});

const toDefinition = (d: Draft) => ({
  name: d.name,
  scope: d.scope,
  enabled: d.enabled,
  condition: toCondition(d.condition),
  actions: d.actions.map(({ action }) =>
    action.kind === 'categorize' ? { ...action, categories: action.categories.map((c) => c.trim()).filter(Boolean) } : action,
  ),
});

function Editor({ rule, choices, aiAvailable }: { rule: Rule | null; choices: Choices; aiAvailable: boolean }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState(() => fromRule(rule));
  const [initialDraft] = useState(draft);
  const [version, setVersion] = useState(rule?.version);
  const [dirty, setDirty] = useState(!rule);
  const [problems, setProblems] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  useKeepFocus(busy);
  // A new rule is savable from the start, but there is nothing to lose until something is changed.
  useUnloadWarning(dirty && (rule !== null || draft !== initialDraft));
  const change = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setDirty(true);
    setNotice('');
  };

  function build(): RuleDefinition | null {
    const parsed = ruleSchema.safeParse(toDefinition(draft));
    setProblems(
      parsed.success
        ? ''
        : [
            ...new Set(
              parsed.error.issues.map((i) => {
                const where = i.path
                  .filter((p) => p !== 'children' && p !== 'child')
                  .map((p) => (typeof p === 'number' ? `#${p + 1}` : String(p)))
                  .join(' ');
                return `${where}: ${i.message}`;
              }),
            ),
          ].join('\n'),
    );
    return parsed.success ? parsed.data : null;
  }

  async function save(overwrite = false) {
    const definition = build();
    if (!definition) return;
    setBusy(true);
    setNotice('');
    try {
      if (!rule) {
        const created = await api<Rule>('/rules', 'POST', definition);
        void navigate(`/rules/${created.id}`, { replace: true });
        return;
      }
      const current = overwrite ? (await api<Rule>(`/rules/${rule.id}`)).version : version;
      const saved = await api<Rule>(`/rules/${rule.id}`, 'PUT', { ...definition, version: current });
      setVersion(saved.version);
      setDirty(false);
      setConflict(false);
      setNotice(`Saved as version ${saved.version}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else setProblems(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const definition = toDefinition(draft);
  const calls = modelCalls(definition);

  return (
    <>
      <p>
        <Link to="/rules">← Rules</Link>
      </p>
      <h1>
        {rule ? 'Edit rule' : 'New rule'}
        {version !== undefined && <span className="badge">v{version}</span>}
      </h1>
      {needsAi(definition) && <AiNotice available={aiAvailable} />}
      <div className="toolbar" inert={busy}>
        <label className="grow">
          Name
          <input maxLength={200} value={draft.name} onChange={(e) => change({ name: e.target.value })} />
        </label>
        <label>
          Scope
          <select value={draft.scope} onChange={(e) => change({ scope: e.target.value as Draft['scope'] })}>
            <option value="any">Any session</option>
            <option value="session">Ingested conversations</option>
            <option value="execution">Prompt executions</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
          Enabled
        </label>
      </div>
      <div className="editor" inert={busy}>
        <section>
          <h2>When</h2>
          <ConditionNode node={draft.condition} level={1} collections={choices.collections} onChange={(condition) => change({ condition })} />
        </section>
        <section>
          <h2>Then</h2>
          <ActionsEditor actions={draft.actions} choices={choices} onChange={(actions) => change({ actions })} />
          <p>{calls === 0 ? 'No model calls: fully deterministic.' : `Up to ${calls} model call(s) per session.`}</p>
          <Preview build={build} />
        </section>
      </div>
      <ErrorNote error={problems} />
      {conflict && (
        <div className="ai-notice" role="alert">
          <p>This rule was changed elsewhere since you opened it.</p>
          <div className="toolbar">
            <button type="button" onClick={() => void save(true)}>
              Overwrite with my version
            </button>
            <ConfirmButton
              label="Discard my changes"
              confirmLabel="Confirm discard"
              onConfirm={() =>
                void api<Rule>(`/rules/${rule!.id}`).then(
                  (latest) => {
                    setDraft(fromRule(latest));
                    setVersion(latest.version);
                    setDirty(false);
                    setConflict(false);
                    setProblems('');
                  },
                  (e) => setProblems(errorText(e)),
                )
              }
            />
          </div>
        </div>
      )}
      <p role="status">{notice}</p>
      <div className="toolbar">
        <button type="button" className="primary" disabled={busy || !dirty} onClick={() => void save()}>
          Save rule
        </button>
        {rule && (
          <ConfirmButton
            label="Delete rule"
            confirmLabel="Delete permanently"
            onConfirm={() =>
              void api(`/rules/${rule.id}`, 'DELETE').then(
                () => navigate('/rules'),
                (e) => setProblems(errorText(e)),
              )
            }
          />
        )}
      </div>
      {rule && (
        <>
          <h2>Reprocess past conversations</h2>
          {dirty && <p>Save the rule first; reprocessing uses the saved version.</p>}
          <ReprocessPanel key={version} url={`/rules/${rule.id}/reprocess`} disabled={dirty} />
          <RuleHistory key={`history-${version}`} ruleId={rule.id} />
        </>
      )}
    </>
  );
}
