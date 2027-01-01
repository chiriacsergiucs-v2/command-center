import { type FormEvent, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Component } from '../../../shared/prompts.js';
import { api } from '../../api';
import { useUnloadWarning } from '../../discard';
import { Clamp } from '../../ui';
import { ErrorNote, useAction, useLoad } from './common';
import { Composer } from './composer';
import { splitTags } from './library';
import { Preview, useLibrary } from './preview';
import { TextEditor } from './selection';
import type { Detail, Prompt, Version } from './types';
import { Runs, Versions } from './versions';

function DetailsForm({ prompt, onSaved }: { prompt: Prompt; onSaved: (p: Prompt) => void }) {
  const action = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action.run(async () => {
      const result = await api<Detail>(`/prompts/${prompt.id}`, 'PATCH', {
        title: form.get('title'),
        category: String(form.get('category')).trim() || null,
        tags: splitTags(String(form.get('tags'))),
        favourite: form.has('favourite'),
        isTemplate: form.has('isTemplate'),
      });
      onSaved(result.prompt);
    });
  };
  return (
    <details>
      <summary>Details</summary>
      <form className="ps-form" onSubmit={submit}>
        <label>
          Title
          <input name="title" defaultValue={prompt.title} required maxLength={200} />
        </label>
        <label>
          Category
          <input name="category" defaultValue={prompt.category ?? ''} maxLength={100} />
        </label>
        <label>
          Tags (comma separated)
          <input name="tags" defaultValue={prompt.tags.join(', ')} />
        </label>
        <label className="ps-check">
          <input type="checkbox" name="favourite" defaultChecked={prompt.favourite} />
          Favourite
        </label>
        <label className="ps-check">
          <input type="checkbox" name="isTemplate" defaultChecked={prompt.isTemplate} />
          Template
        </label>
        <div>
          <button type="submit" disabled={action.busy}>
            Save details
          </button>
        </div>
        <ErrorNote error={action.error} />
      </form>
    </details>
  );
}

/** Text editor next to a preview of the saved version. */
function TextPane({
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
  const [pane, setPane] = useState<'edit' | 'preview'>('edit');
  const components = useMemo<Component[]>(
    () => (version.components.length ? version.components : [{ id: 'body', kind: 'text', text: version.body }]),
    [version],
  );
  const lib = useLibrary(components);
  return (
    <>
      <div className="toolbar ps-narrow">
        <button type="button" aria-pressed={pane === 'edit'} onClick={() => setPane('edit')}>
          Editor
        </button>
        <button type="button" aria-pressed={pane === 'preview'} onClick={() => setPane('preview')}>
          Preview
        </button>
      </div>
      <div className="ps-split">
        <div className={pane === 'edit' ? '' : 'ps-off'}>
          <TextEditor promptId={promptId} version={version} onSaved={onSaved} onDirty={onDirty} />
        </div>
        <div className={pane === 'preview' ? '' : 'ps-off'}>
          <Preview components={components} declared={version.variables} library={lib.library} />
        </div>
      </div>
    </>
  );
}

const TABS = ['Text', 'Composer', 'Versions', 'Runs'] as const;

function Loaded({ initial }: { initial: Detail }) {
  const [detail, setDetail] = useState(initial);
  const [tab, setTab] = useState<(typeof TABS)[number]>(initial.version.components.length ? 'Composer' : 'Text');
  const { prompt, version } = detail;
  // A new version remounts both panes, so unsaved changes in one block the other.
  const [textDirty, setTextDirty] = useState(false);
  const [composerDirty, setComposerDirty] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  useUnloadWarning(textDirty || composerDirty);
  const saved = (v: Version) => setDetail((d) => ({ prompt: { ...d.prompt, currentVersion: v.version }, version: v }));
  const id = prompt.id;
  return (
    <div className="ps">
      <p>
        <Link to="/prompts">← Prompts</Link>
      </p>
      <Clamp as="h1" lines={3}>
        {prompt.title} <span className="ps-muted">v{version.version}</span>
      </Clamp>
      <DetailsForm prompt={prompt} onSaved={(p) => setDetail((d) => ({ ...d, prompt: p }))} />
      {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of buttons; <fieldset> is for form fields and brings border and sizing styles */}
      <div className="toolbar" role="group" aria-label="View">
        {TABS.map((t) => (
          <button type="button" key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {/* Text and Composer stay mounted so unsaved changes survive switching tabs. */}
      <div hidden={tab !== 'Text'}>
        {composerDirty && <p className="ps-notice">Save or discard your changes on the Composer tab first.</p>}
        <div inert={composerDirty || rollingBack}>
          <TextPane key={version.version} promptId={id} version={version} onSaved={saved} onDirty={setTextDirty} />
        </div>
      </div>
      <div hidden={tab !== 'Composer'}>
        {textDirty && <p className="ps-notice">Save or discard your changes on the Text tab first.</p>}
        <div inert={textDirty || rollingBack}>
          <Composer key={version.version} promptId={id} version={version} onSaved={saved} onDirty={setComposerDirty} />
        </div>
      </div>
      {tab === 'Versions' && (
        <Versions key={version.version} promptId={id} current={version.version} unsaved={textDirty || composerDirty} onSaved={saved} onBusy={setRollingBack} />
      )}
      {tab === 'Runs' && <Runs promptId={id} />}
    </div>
  );
}

export function Editor() {
  const { id = '' } = useParams();
  const result = useLoad<Detail>(`/prompts/${encodeURIComponent(id)}`);
  if (result.error)
    return (
      <>
        <p>
          <Link to="/prompts">← Prompts</Link>
        </p>
        <ErrorNote error={result.error} retry={result.reload} />
      </>
    );
  if (result.data?.prompt.id !== id) return <p className="loading">Loading…</p>;
  return <Loaded key={id} initial={result.data} />;
}
