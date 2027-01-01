import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { VARIABLE_NAME } from '../../../shared/compose.js';
import { type DiffPart, type ProtectedSpan, SNIPPET_KINDS } from '../../../shared/prompts.js';
import { api } from '../../api';
import { useKeepFocus } from '../../discard';
import { AddSelect } from '../collections/util';
import { Confirm, ErrorNote, isStale, label, StaleNote, useAction, useLoad } from './common';
import type { Snippet, Version } from './types';

interface Proposal {
  baseVersion: number;
  start: number;
  end: number;
  body: string;
  diff: DiffPart[];
}
interface Hunk {
  removed: string;
  added: string;
}

/** Groups a diff into unchanged text and changes; changes split only by whitespace are one change. */
function hunks(parts: DiffPart[]): (string | Hunk)[] {
  const out: (string | Hunk)[] = [];
  let open: Hunk | null = null;
  parts.forEach((part, i) => {
    if (part.type !== 'same') {
      if (!open) {
        open = { removed: '', added: '' };
        out.push(open);
      }
      open[part.type] += part.value;
    } else if (open && !part.value.trim() && parts[i + 1] && parts[i + 1]!.type !== 'same') {
      open.removed += part.value;
      open.added += part.value;
    } else {
      open = null;
      out.push(part.value);
    }
  });
  return out;
}

function ProposalReview({
  promptId,
  version,
  proposal,
  onSaved,
  onReject,
  dirty,
  onBusy,
}: {
  promptId: string;
  version: Version;
  proposal: Proposal;
  onSaved: (v: Version) => void;
  onReject: () => void;
  dirty: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const pieces = useMemo(() => hunks(proposal.diff), [proposal]);
  const [accepted, setAccepted] = useState<boolean[]>(() => pieces.map(() => true));
  const action = useAction();
  const changes = pieces.filter((p) => typeof p !== 'string').length;
  useEffect(() => {
    onBusy(action.busy);
    return () => onBusy(false);
  }, [action.busy, onBusy]);
  const apply = () =>
    void action.run(async () => {
      const text = pieces.map((p, i) => (typeof p === 'string' ? p : accepted[i] ? p.added : p.removed)).join('');
      const body = version.body.slice(0, proposal.start) + text + version.body.slice(proposal.end);
      const saved = await api<{ version: Version }>(`/prompts/${promptId}/versions`, 'POST', {
        baseVersion: proposal.baseVersion,
        body,
        changeSummary: 'Accepted AI proposal',
      });
      onSaved(saved.version);
    });
  return (
    <section className="card" aria-label="Proposed change">
      <h2>Proposed change ({changes})</h2>
      <p className="ps-muted">Press a change to accept or reject it.</p>
      <div className="ps-text">
        {pieces.map((p, i) =>
          typeof p === 'string' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: derived from one fixed text and never reordered; position is the identity
            <span key={i}>{p}</span>
          ) : (
            <button
              type="button"
              // biome-ignore lint/suspicious/noArrayIndexKey: derived from one fixed text and never reordered; position is the identity
              key={i}
              className={`ps-hunk${accepted[i] ? '' : ' off'}`}
              aria-pressed={accepted[i]}
              aria-label={`Replace “${p.removed}” with “${p.added}”`}
              onClick={() => setAccepted(accepted.map((a, j) => (j === i ? !a : a)))}
            >
              <del>{p.removed}</del>
              <ins>{p.added}</ins> {accepted[i] ? '✓' : '✗'}
            </button>
          ),
        )}
      </div>
      <div className="toolbar">
        <button
          type="button"
          className="primary"
          disabled={dirty || action.busy || !accepted.some((a, i) => a && typeof pieces[i] !== 'string')}
          onClick={apply}
        >
          Apply accepted
        </button>
        <button type="button" onClick={onReject}>
          Reject all
        </button>
      </div>
      {dirty && <p className="ps-muted">Save or discard your typed changes first: applying would drop them.</p>}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** A textarea shows "\n" line breaks; the stored body may use "\r\n". */
function storedOffset(body: string, shown: number): number {
  let at = 0;
  for (let seen = 0; seen < shown && at < body.length; seen += 1, at += 1) if (body[at] === '\r' && body[at + 1] === '\n') at += 1;
  return at;
}

function Highlighted({ text, spans }: { text: string; spans: ProtectedSpan[] }) {
  const out: ReactNode[] = [];
  let at = 0;
  [...spans]
    .sort((a, b) => a.start - b.start)
    .forEach((s, i) => {
      if (s.start < at) return;
      // biome-ignore lint/suspicious/noArrayIndexKey: derived from one fixed text and never reordered; position is the identity
      out.push(text.slice(at, s.start), <mark key={i}>{text.slice(s.start, s.end)}</mark>);
      at = s.end;
    });
  out.push(text.slice(at), '\u200b');
  return <>{out}</>;
}

type Mode = 'keep' | 'improve' | 'rewrite' | 'replace' | 'optional' | 'variable' | 'snippet';
const MODES: [Mode, string][] = [
  ['keep', 'Keep unchanged'],
  ['improve', 'Improve'],
  ['rewrite', 'Rewrite'],
  ['replace', 'Replace'],
  ['optional', 'Make optional'],
  ['variable', 'Convert to variable'],
  ['snippet', 'Extract as snippet'],
];

export function TextEditor({
  promptId,
  version,
  onSaved,
  onDirty,
}: {
  promptId: string;
  version: Version;
  onSaved: (v: Version) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const shownBody = useMemo(() => version.body.replace(/\r\n?/g, '\n'), [version.body]);
  const [draft, setDraft] = useState(shownBody);
  const [summary, setSummary] = useState('');
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [mode, setMode] = useState<Mode | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [unlocking, setUnlocking] = useState<{ start: number; end: number } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const action = useAction();
  const snippets = useLoad<{ snippets: Snippet[] }>('/snippets');

  /** Puts a snippet reference where the cursor is, replacing any selection. */
  const insertSnippet = (id: string) => {
    const field = area.current;
    if (!field) return;
    field.focus();
    field.setRangeText(`{{snippet:${id}}}`, field.selectionStart, field.selectionEnd, 'end');
    setDraft(field.value);
    setSelection({ start: field.selectionStart, end: field.selectionEnd });
    setMode(null);
    setUnlocking(null);
  };

  const composed = version.components.length > 0;
  const dirty = draft !== shownBody;
  const [reviewBusy, setReviewBusy] = useState(false);
  const busy = action.busy || reviewBusy;
  useKeepFocus(busy);
  // A pending request creates a version too, which remounts both tabs: it counts as unsaved work.
  useEffect(() => onDirty(dirty || busy), [dirty, busy, onDirty]);
  const start = storedOffset(version.body, selection.start);
  const end = storedOffset(version.body, selection.end);
  const selected = !dirty && end > start;
  const locked = version.protectedSpans.filter((s) => s.start < end && start < s.end);
  const marks = useMemo(
    () =>
      version.protectedSpans.flatMap((s) => {
        const text = version.body.slice(s.start, s.end).replace(/\r\n?/g, '\n');
        const before = version.body.slice(0, s.start).replace(/\r\n?/g, '\n').length;
        const at = dirty ? draft.indexOf(text) : before;
        return at < 0 ? [] : [{ start: at, end: at + text.length }];
      }),
    [version, draft, dirty],
  );

  const done = (v: Version) => {
    setMode(null);
    setProposal(null);
    setUnlocking(null);
    onSaved(v);
  };
  const edit = (name: string, extra: Record<string, unknown> = {}) =>
    action.run(async () => {
      const result = await api<{ version?: Version; proposal?: Proposal }>(`/prompts/${promptId}/edit/${name}`, 'POST', {
        version: version.version,
        start,
        end,
        ...extra,
      });
      if (result.proposal) {
        setProposal(result.proposal);
        setMode(null);
      } else if (result.version) done(result.version);
    });
  const save = (baseVersion = version.version) =>
    void action.run(async () => {
      const result = await api<{ version: Version }>(`/prompts/${promptId}/versions`, 'POST', {
        baseVersion,
        body: draft,
        changeSummary: summary || null,
      });
      done(result.version);
    });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    if (mode === 'keep') void edit('lock', value('reason') ? { reason: value('reason') } : {});
    else if (mode === 'improve' || mode === 'rewrite') void edit(mode, value('instruction') ? { instruction: value('instruction') } : {});
    else if (mode === 'replace') {
      const by = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
      const text = String(form.get('text') ?? '');
      if (by === 'ai') void edit('replace', { instruction: text });
      else void edit('replace', { text });
    } else if (mode === 'optional') void edit('optional', value('name') ? { name: value('name') } : {});
    else if (mode === 'variable') void edit('variable', { name: value('name') });
    else if (mode === 'snippet') void edit('extract-snippet', { title: value('title'), kind: value('kind') });
  };

  return (
    <div inert={busy}>
      {composed && <p className="ps-notice">This prompt is composed: change its text in the Composer tab. You can still lock and unlock text here.</p>}
      {!composed && (snippets.data?.snippets.length ?? 0) > 0 && (
        <div className="toolbar">
          <AddSelect label="Insert snippet at cursor" visibleLabel onAdd={insertSnippet}>
            <option value="">Choose…</option>
            {snippets.data!.snippets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </AddSelect>
        </div>
      )}
      <div className="ps-editor">
        <div className="ps-backdrop" aria-hidden="true">
          <Highlighted text={draft} spans={marks} />
        </div>
        <textarea
          ref={area}
          aria-label="Prompt text"
          value={draft}
          readOnly={composed}
          spellCheck={false}
          onChange={(e) => {
            setDraft(e.target.value);
            setMode(null);
          }}
          onSelect={(e) => {
            const next = { start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd };
            if (next.start === selection.start && next.end === selection.end) return;
            setSelection(next);
            setMode(null);
            setUnlocking(null);
            action.clear();
          }}
        />
      </div>

      {dirty && (
        <div className="toolbar">
          <input
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            maxLength={500}
            placeholder="Change summary (optional)"
            aria-label="Change summary"
          />
          <button type="button" className="primary" disabled={action.busy} onClick={() => save()}>
            Save new version
          </button>
          <Confirm
            question="Discard typed changes?"
            confirmLabel="Discard"
            onConfirm={() => {
              setDraft(shownBody);
              action.clear();
            }}
          >
            Discard
          </Confirm>
          <span className="ps-muted">Save or discard to use selection actions.</span>
        </div>
      )}

      {selected ? (
        // biome-ignore lint/a11y/useSemanticElements: a labelled group of buttons; <fieldset> is for form fields
        <div className="ps-actions" role="group" aria-label="Selection actions">
          {MODES.map(([key, text]) => {
            const onlyText = composed && key !== 'keep';
            return (
              <button
                type="button"
                key={key}
                aria-pressed={mode === key}
                disabled={action.busy || onlyText || (locked.length > 0 && ['optional', 'variable', 'snippet', 'keep'].includes(key))}
                onClick={() => {
                  setMode(key);
                  action.clear();
                }}
              >
                {text}
              </button>
            );
          })}
          {locked.length > 0 && (
            <button type="button" onClick={() => setUnlocking({ start, end })}>
              Unlock
            </button>
          )}
        </div>
      ) : (
        !dirty && <p className="ps-muted">Select text to lock, improve, rewrite, replace or convert it.</p>
      )}

      {selected && mode && (
        <form key={mode} className="card ps-form" onSubmit={submit}>
          {mode === 'keep' && (
            <label>
              Reason (optional)
              {/* biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field */}
              <input name="reason" maxLength={200} autoFocus />
            </label>
          )}
          {(mode === 'improve' || mode === 'rewrite') && (
            <label>
              Instruction (optional)
              {/* biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field */}
              <input name="instruction" maxLength={2000} autoFocus />
            </label>
          )}
          {mode === 'replace' && (
            <label>
              New text, or what the AI should write
              {/* biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field */}
              <textarea name="text" rows={3} autoFocus />
            </label>
          )}
          {mode === 'optional' && (
            <label>
              Switch name (optional)
              {/* biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field */}
              <input name="name" pattern={VARIABLE_NAME.source} spellCheck={false} title="Letters, digits and _, not starting with a digit" autoFocus />
            </label>
          )}
          {mode === 'variable' && (
            <label>
              Variable name
              <input
                name="name"
                required
                pattern={VARIABLE_NAME.source}
                spellCheck={false}
                title="Letters, digits and _, not starting with a digit"
                // biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field
                autoFocus
              />
            </label>
          )}
          {mode === 'snippet' && (
            <>
              <label>
                Snippet title
                {/* biome-ignore lint/a11y/noAutofocus: the user just opened this form, so focus moves to its first field */}
                <input name="title" required maxLength={200} autoFocus />
              </label>
              <label>
                Kind
                <select name="kind">
                  {SNIPPET_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {label(k)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <div className="toolbar">
            {mode === 'replace' ? (
              <>
                <button type="submit" value="text" disabled={action.busy}>
                  Replace with this text
                </button>
                <button type="submit" value="ai" disabled={action.busy}>
                  Ask AI to replace
                </button>
              </>
            ) : (
              <button type="submit" disabled={action.busy}>
                {action.busy ? 'Working…' : 'Apply'}
              </button>
            )}
            <button type="button" onClick={() => setMode(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {unlocking && (
        // biome-ignore lint/a11y/useSemanticElements: an inline confirmation group, not a set of form fields, so <fieldset> does not fit
        <div className="card ps-notice" role="group" aria-label="Confirm unlock">
          <p>Unlock the protected text in this range? AI actions and edits will be able to change it. The unlock is recorded in the audit log.</p>
          <pre className="ps-text">{version.body.slice(unlocking.start, unlocking.end)}</pre>
          <div className="toolbar">
            <button
              type="button"
              className="primary"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  const result = await api<{ version: Version }>(`/prompts/${promptId}/edit/unlock`, 'POST', { version: version.version, ...unlocking });
                  done(result.version);
                })
              }
            >
              Yes, unlock
            </button>
            {/* biome-ignore lint/a11y/noAutofocus: focus moves to the confirmation, on the choice that changes nothing */}
            <button type="button" autoFocus onClick={() => setUnlocking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {isStale(action.error) ? <StaleNote promptId={promptId} busy={action.busy} onSave={save} /> : <ErrorNote error={action.error} />}
      {proposal && (
        <ProposalReview
          key={proposal.body}
          promptId={promptId}
          version={version}
          proposal={proposal}
          onSaved={done}
          onReject={() => setProposal(null)}
          dirty={dirty}
          onBusy={setReviewBusy}
        />
      )}

      {version.protectedSpans.length > 0 && (
        <section aria-label="Protected text">
          <h2>🔒 Protected text</h2>
          <ul className="ps-list">
            {version.protectedSpans.map((s) => (
              <li key={s.start} className="card ps-head">
                <div className="ps-grow">
                  <pre className="ps-text ps-locked">{version.body.slice(s.start, s.end)}</pre>
                  {s.reason && <span className="ps-muted">{s.reason}</span>}
                </div>
                <Confirm
                  question="Unlock this text? This is audited."
                  confirmLabel="Yes, unlock"
                  disabled={dirty || action.busy}
                  onConfirm={() =>
                    void action.run(async () => {
                      const result = await api<{ version: Version }>(`/prompts/${promptId}/edit/unlock`, 'POST', {
                        version: version.version,
                        start: s.start,
                        end: s.end,
                      });
                      done(result.version);
                    })
                  }
                >
                  Unlock…
                </Confirm>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
