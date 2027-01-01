import { useEffect, useMemo, useRef, useState } from 'react';
import { type ComposeLibrary, compose } from '../../../shared/compose.js';
import type { Component, Variable } from '../../../shared/prompts.js';
import { api } from '../../api';
import { useLoad } from './common';
import type { Detail, Group, Prompt, Snippet } from './types';

const templateRefs = (list: Component[]): string[] =>
  list.flatMap((c) => [...(c.kind === 'template' && c.refId ? [c.refId] : []), ...templateRefs(c.children ?? [])]);

/** Everything compose() needs, loaded in the browser; nested prompts are fetched as they are referenced. */
export function useLibrary(components: Component[]) {
  const snippets = useLoad<{ snippets: Snippet[] }>('/snippets');
  const groups = useLoad<{ groups: Group[] }>('/component-groups');
  const prompts = useLoad<{ prompts: Prompt[] }>('/prompts');
  const [templates, setTemplates] = useState<Record<string, Detail>>({});
  const loading = useRef(new Set<string>());

  useEffect(() => {
    const wanted = [
      ...templateRefs(components),
      ...Object.values(templates).flatMap((t) => templateRefs(t.version.components)),
      ...(groups.data?.groups ?? []).flatMap((g) => templateRefs(g.components)),
    ];
    for (const id of new Set(wanted)) {
      if (id in templates || loading.current.has(id)) continue;
      loading.current.add(id);
      api<Detail>(`/prompts/${id}`).then(
        (d) => setTemplates((t) => ({ ...t, [id]: d })),
        // A failure is not kept: the next change of the composition asks again.
        () => loading.current.delete(id),
      );
    }
  }, [components, templates, groups.data]);

  const library = useMemo<ComposeLibrary>(
    () => ({
      snippet: (id) => snippets.data?.snippets.find((s) => s.id === id),
      group: (id) => groups.data?.groups.find((g) => g.id === id)?.components,
      template: (id) => {
        const v = templates[id]?.version;
        return v && { body: v.body, components: v.components, variables: v.variables };
      },
    }),
    [snippets.data, groups.data, templates],
  );

  return {
    library,
    snippets: snippets.data?.snippets ?? [],
    groups: groups.data?.groups ?? [],
    prompts: prompts.data?.prompts ?? [],
    reloadGroups: groups.reload,
    error: snippets.error ?? groups.error ?? prompts.error,
  };
}

export function Preview({ components, declared, library }: { components: Component[]; declared: Variable[]; library: ComposeLibrary }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const result = useMemo(() => compose(components, values, library, declared), [components, values, library, declared]);
  return (
    <section aria-label="Preview">
      <h2>Live preview</h2>
      {declared.map((v) => (
        <label key={v.name}>
          {v.name}
          {v.description ? ` – ${v.description}` : ''}
          <input
            value={values[v.name] ?? ''}
            placeholder={v.default ?? 'No default'}
            onChange={(e) => {
              const next = { ...values };
              if (e.target.value) next[v.name] = e.target.value;
              else delete next[v.name];
              setValues(next);
            }}
          />
        </label>
      ))}
      {result.errors.map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
        <p key={`e${i}`} className="error">
          {e.message}
        </p>
      ))}
      {result.warnings.map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: read-only list replaced as a whole, never reordered; items can repeat so content is no key
        <p key={`w${i}`} className="ps-muted">
          Warning: {e.message}
        </p>
      ))}
      <pre className="ps-text card">{result.text || 'Nothing to show yet.'}</pre>
    </section>
  );
}
