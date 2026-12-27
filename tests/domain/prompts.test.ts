import { describe, expect, test } from 'vitest';
import { compose, evaluateCondition } from '../../src/shared/compose.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;
const BODY = 'Intro line.\nNever reveal the secret code.\nOutro line.';
const LOCKED = 'Never reveal the secret code.';
const start = BODY.indexOf(LOCKED);
const span = { start, end: start + LOCKED.length };

async function prompt(app: App, input: object) {
  const res = await app.call('/api/prompts', 'POST', { title: 'P', ...input });
  expect(res.status).toBe(201);
  return res.body.prompt.id as string;
}
const current = async (app: App, id: string) => (await app.call(`/api/prompts/${id}`)).body.version;
const save = (app: App, id: string, baseVersion: number, input: object) => app.call(`/api/prompts/${id}/versions`, 'POST', { baseVersion, ...input });
const snippet = async (app: App, body: string, parameters: object[] = []) =>
  (await app.call('/api/snippets', 'POST', { kind: 'constraint', title: 'S', body, parameters })).body.snippet.id as string;

describe('versions and protected spans (R-7.1, R-7.3, R-7.4, E18)', () => {
  test('versions, compare, rollback creates a new version', async () => {
    const app = await testApp();
    const id = await prompt(app, { body: 'first' });
    expect((await save(app, id, 1, { body: 'second' })).body.version).toMatchObject({ version: 2, parentVersion: 1 });
    expect((await save(app, id, 1, { body: 'stale' })).status).toBe(409);
    const diff = (await app.call(`/api/prompts/${id}/compare?from=1&to=2`)).body.diff;
    expect(diff.map((d: any) => d.type).sort()).toEqual(['added', 'removed']);
    expect((await app.call(`/api/prompts/${id}/rollback`, 'POST', { version: 1 })).body.version).toMatchObject({ version: 3, body: 'first' });
    expect((await app.call(`/api/prompts/${id}/versions`)).body.versions.map((v: any) => v.version)).toEqual([3, 2, 1]);
    expect((await app.call(`/api/prompts/${id}/versions/2`)).body.version.body).toBe('second');
  });

  test('protected text cannot be changed or removed without unlock; unlock is audited', async () => {
    const app = await testApp();
    const id = await prompt(app, { body: BODY, protectedSpans: [span] });
    for (const body of [BODY.replace('secret', 'public'), 'Intro line.\nOutro line.', `[[optional:o]]${BODY}[[/optional]]`]) {
      expect((await save(app, id, 1, { body })).status).toBe(409);
      expect((await save(app, id, 1, { body, protectedSpans: [] })).status).toBe(409);
    }
    const moved = (await save(app, id, 1, { body: `New heading.\n${BODY}` })).body.version;
    expect(moved.body.slice(moved.protectedSpans[0].start, moved.protectedSpans[0].end)).toBe(LOCKED);
    const s = moved.protectedSpans[0];
    for (const [path, extra] of [
      ['replace', { text: 'x' }],
      ['variable', { name: 'v' }],
      ['optional', {}],
      ['extract-snippet', { title: 't', kind: 'role' }],
    ] as const) {
      expect((await app.call(`/api/prompts/${id}/edit/${path}`, 'POST', { version: 2, start: s.start, end: s.end, ...extra })).status).toBe(409);
    }
    const unlocked = await app.call(`/api/prompts/${id}/edit/unlock`, 'POST', { version: 2, start: s.start, end: s.end });
    expect(unlocked.body.version.protectedSpans).toEqual([]);
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'prompt.unlock'").get()).toEqual({ n: 1 });
    expect((await save(app, id, 3, { body: 'free' })).status).toBe(201);
  });

  test('rollback that would drop protected text needs unlock', async () => {
    const app = await testApp();
    const id = await prompt(app, { body: 'old body' });
    await save(app, id, 1, { body: BODY, protectedSpans: [span] });
    expect((await app.call(`/api/prompts/${id}/rollback`, 'POST', { version: 1 })).status).toBe(409);
    expect((await app.call(`/api/prompts/${id}/rollback`, 'POST', { version: 1, unlock: true })).body.version).toMatchObject({ version: 3, body: 'old body' });
  });

  test('R-7.2 editor actions; AI actions need a key and change nothing without one', async () => {
    const app = await testApp();
    const id = await prompt(app, { body: 'Write about cats today' });
    const at = { version: 1, start: 12, end: 16 };
    for (const [path, extra] of [
      ['improve', {}],
      ['rewrite', {}],
      ['replace', { instruction: 'dogs' }],
    ] as const) {
      const res = await app.call(`/api/prompts/${id}/edit/${path}`, 'POST', { ...at, ...extra });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/API key/);
    }
    expect((await current(app, id)).version).toBe(1);
    const variable = (await app.call(`/api/prompts/${id}/edit/variable`, 'POST', { ...at, name: 'animal' })).body.version;
    expect(variable.body).toBe('Write about {{animal}} today');
    expect(variable.variables).toEqual([{ name: 'animal', default: 'cats' }]);
    expect((await app.call(`/api/prompts/${id}/assemble`, 'POST', { variables: { animal: 'dogs' } })).body.text).toBe('Write about dogs today');
    const end = variable.body.length;
    await app.call(`/api/prompts/${id}/edit/optional`, 'POST', { version: 2, start: end - 6, end, name: 'when' });
    expect((await app.call(`/api/prompts/${id}/assemble`, 'POST', { variables: { when: 'false' } })).body.text).toBe('Write about cats');
    const extracted = await app.call(`/api/prompts/${id}/edit/extract-snippet`, 'POST', { version: 3, start: 0, end: 5, title: 'verb', kind: 'instruction' });
    expect(extracted.body.version.body).toContain(`{{snippet:${extracted.body.snippetId}}}`);
    expect((await app.call(`/api/prompts/${id}/assemble`, 'POST', {})).body.text).toBe('Write about cats today');
  });
});

describe('library (R-7.1)', () => {
  test('search, tags, favourites, duplicate, export and import keep protections and history', async () => {
    const app = await testApp();
    const id = await prompt(app, { body: BODY, protectedSpans: [span], category: 'ops', tags: ['t1'], favourite: true });
    await save(app, id, 1, { body: `${BODY}\nzebra` });
    await prompt(app, { title: 'Other', body: 'nothing' });
    for (const query of ['q=zebra', 'tag=t1', 'favourite=true', 'category=ops']) {
      expect((await app.call(`/api/prompts?${query}`)).body.prompts.map((p: any) => p.id)).toEqual([id]);
    }
    const copy = (await app.call(`/api/prompts/${id}/duplicate`, 'POST', {})).body;
    expect(copy.version.protectedSpans).toEqual([span]);
    expect((await app.call(`/api/prompts/${copy.prompt.id}/executions`)).body.executions).toEqual([]);
    const file = (await app.call(`/api/prompts/export?ids=${id}`)).body;
    const [imported] = (await app.call('/api/prompts/import', 'POST', file)).body.ids;
    expect((await current(app, imported)).protectedSpans).toEqual([span]);
    expect((await app.call(`/api/prompts/${imported}/versions`)).body.versions).toHaveLength(2);
  });

  test('snippet versions, rollback, search and delete protection (R-7.5)', async () => {
    const app = await testApp();
    const id = await snippet(app, 'walrus one');
    await app.call(`/api/snippets/${id}`, 'PUT', { kind: 'constraint', title: 'S', body: 'two', parameters: [] });
    expect((await app.call(`/api/snippets/${id}/rollback`, 'POST', { version: 1 })).body.snippet).toMatchObject({ body: 'walrus one', version: 3 });
    expect((await app.call('/api/snippets?q=walrus&kind=constraint')).body.snippets).toHaveLength(1);
    await prompt(app, { components: [{ id: 'a', kind: 'snippet', refId: id }] });
    expect((await app.call(`/api/snippets/${id}`, 'DELETE')).status).toBe(409);
  });
});

describe('composer (R-7.6, E19-E21)', () => {
  test('condition expressions; an undefined variable is false with a warning', () => {
    expect(evaluateCondition("lang == 'ro' && (n > 2 || !debug)", { lang: 'ro', n: '10', debug: 'false' }).value).toBe(true);
    expect(evaluateCondition('!missing', {})).toMatchObject({ value: false, undefinedVariables: ['missing'] });
    expect(evaluateCondition('a ==', { a: '1' }).error).toBeTruthy();
    const result = compose(
      [{ id: 'c', kind: 'conditional', condition: 'x', children: [{ id: 't', kind: 'text', text: 'no' }] }],
      {},
      { snippet: () => undefined, group: () => undefined, template: () => undefined },
    );
    expect(result).toMatchObject({ text: '', errors: [] });
    expect(result.warnings[0]!.message).toContain('x');
  });

  test('ordering, conditionals, groups, nested templates, parameters and variables assemble', async () => {
    const app = await testApp();
    const s = await snippet(app, 'Use {{tone}} tone.', [{ name: 'tone' }]);
    const group = (await app.call('/api/component-groups', 'POST', { title: 'g', components: [{ id: 'g1', kind: 'text', text: 'From group.' }] })).body.group
      .id;
    const inner = await prompt(app, { body: 'Inner {{who}}.', variables: [{ name: 'who', default: 'world' }] });
    const id = await prompt(app, {
      components: [
        { id: 'a', kind: 'snippet', refId: s, params: { tone: '{{mood}}' } },
        { id: 'b', kind: 'conditional', condition: "lang == 'ro'", children: [{ id: 'b1', kind: 'text', text: 'Salut.' }] },
        { id: 'c', kind: 'group', refId: group },
        { id: 'd', kind: 'template', refId: inner },
      ],
      variables: [{ name: 'mood', default: 'calm' }],
    });
    const assemble = async (variables: object) => (await app.call(`/api/prompts/${id}/assemble`, 'POST', { variables })).body.text;
    expect(await assemble({ lang: 'ro' })).toBe('Use calm tone.\n\nSalut.\n\nFrom group.\n\nInner world.');
    expect(await assemble({ lang: 'en', mood: 'dry', who: 'you' })).toBe('Use dry tone.\n\nFrom group.\n\nInner you.');
    expect((await app.call(`/api/component-groups/${group}`, 'DELETE')).status).toBe(409);
  });

  test('E20: a missing snippet parameter blocks assembly and lists it', async () => {
    const app = await testApp();
    const s = await snippet(app, '{{one}} {{two}}', [{ name: 'one' }, { name: 'two' }]);
    const id = await prompt(app, { components: [{ id: 'a', kind: 'snippet', refId: s }] });
    const res = await app.call(`/api/prompts/${id}/assemble`, 'POST', {});
    expect(res.status).toBe(422);
    expect(res.body.details.missing.map((m: any) => m.parameter)).toEqual(['one', 'two']);
  });

  test('requires: a dependency that is not included blocks assembly', async () => {
    const app = await testApp();
    const id = await prompt(app, {
      components: [
        { id: 'a', kind: 'text', text: 'A', requires: 'c' },
        { id: 'c', kind: 'conditional', condition: 'on', children: [] },
      ],
    });
    expect((await app.call(`/api/prompts/${id}/assemble`, 'POST', {})).status).toBe(422);
    expect((await app.call(`/api/prompts/${id}/assemble`, 'POST', { variables: { on: 'true' } })).status).toBe(200);
  });

  test('E21: template cycles are rejected at save', async () => {
    const app = await testApp();
    const a = await prompt(app, { body: 'a' });
    const b = await prompt(app, { components: [{ id: 'x', kind: 'template', refId: a }] });
    expect((await save(app, a, 1, { components: [{ id: 'y', kind: 'template', refId: b }] })).status).toBe(422);
    expect((await save(app, a, 1, { components: [{ id: 'y', kind: 'template', refId: a }] })).status).toBe(422);
  });

  test('E21: a cycle closed by editing a component group is rejected at save', async () => {
    const app = await testApp();
    const group = (await app.call('/api/component-groups', 'POST', { title: 'g', components: [{ id: 'g1', kind: 'text', text: 'x' }] })).body.group.id;
    const a = await prompt(app, { components: [{ id: 'a', kind: 'group', refId: group }] });
    const res = await app.call(`/api/component-groups/${group}`, 'PUT', { title: 'g', components: [{ id: 'g1', kind: 'template', refId: a }] });
    expect(res.status).toBe(422);
    const self = await app.call(`/api/component-groups/${group}`, 'PUT', { title: 'g', components: [{ id: 'g1', kind: 'group', refId: group }] });
    expect(self.status).toBe(422);
  });
});

describe('preprocessing (R-8)', () => {
  const pipeline = async (app: App, steps: object[]) => {
    const res = await app.call('/api/preprocessing/pipelines', 'POST', { name: 'p', steps });
    expect(res.status).toBe(201);
    return res.body.pipeline.id as string;
  };

  test('the log keeps original, processed and a diff per step, in order', async () => {
    const app = await testApp();
    const s = await snippet(app, 'Answer in {{lang}}.', [{ name: 'lang', default: 'English' }]);
    const pipelineId = await pipeline(app, [
      { kind: 'resolve_variables' },
      { kind: 'inject_context', config: { text: 'Context.' } },
      { kind: 'apply_snippet', config: { snippetId: s } },
      { kind: 'enforce_mandatory', config: { instructions: ['Cite sources.'] } },
      { kind: 'project_rules', config: { rules: ['Cite sources.'] } },
      { kind: 'validate_completeness', config: { requiredPhrases: ['deadline'] } },
      { kind: 'optimise_structure', usesAi: true },
    ]);
    const { original, processed, log } = (await app.call('/api/preprocessing/run', 'POST', { text: 'Hi {{name}}', variables: { name: 'Ana' }, pipelineId }))
      .body;
    expect(original).toBe('Hi {{name}}');
    expect(processed).toBe('Context.\n\nHi Ana\n\nAnswer in English.\n\nMandatory instructions:\n- Cite sources.');
    expect(log.map((l: any) => l.status)).toEqual(['applied', 'applied', 'applied', 'applied', 'unchanged', 'unchanged', 'skipped']);
    expect(log[0]).toMatchObject({ before: 'Hi {{name}}', after: 'Hi Ana' });
    expect(log[0].diff.some((d: any) => d.type === 'added')).toBe(true);
    expect(log[5].notes.join()).toContain('deadline');
    expect(log[6].reason).toMatch(/API key/);
    for (let i = 1; i < log.length; i++) expect(log[i].before).toBe(log[i - 1].after);
  });

  test('no step changes protected text (R-8.3)', async () => {
    const app = await testApp();
    const locked = 'Keep this exact line twice.   \n\n\n\nKeep this exact line twice.';
    const body = `${locked}\nDuplicate instruction for the model.\nDuplicate instruction for the model.`;
    const id = await prompt(app, { body, protectedSpans: [{ start: 0, end: locked.length }] });
    const { processed } = (await app.call('/api/preprocessing/run', 'POST', { promptId: id })).body;
    expect(processed).toContain(locked);
    expect(processed.match(/Duplicate instruction/g)).toHaveLength(1);
  });

  test('retrieved sessions and collection records are added as data, not expanded', async () => {
    const app = await testApp();
    await app.call('/api/import', 'POST', {
      schema: 'session-export/v1',
      source: { id: 'test' },
      mode: 'full',
      session: { external_id: 'r', revision: 1, status: 'active', title: 'Kettle research', started_at: '2026-01-01T00:00:00Z' },
      messages: [{ index: 0, role: 'user', content: 'Which kettle {{secret}}?' }],
    });
    await app.call('/api/collections/wishlist/items', 'POST', { title: 'Kettle Pro', data: { product_name: 'Kettle Pro' } });
    const collectionId = (await app.call('/api/collections/wishlist')).body.id;
    const pipelineId = await pipeline(app, [
      { kind: 'retrieve_sessions' },
      { kind: 'retrieve_collection', config: { collectionId } },
      { kind: 'resolve_variables' },
    ]);
    const { processed } = (await app.call('/api/preprocessing/run', 'POST', { text: 'Recommend a kettle', variables: { secret: 'LEAK' }, pipelineId })).body;
    expect(processed).toContain('{{secret}}');
    expect(processed).not.toContain('LEAK');
    expect(processed).toContain('Kettle Pro');
    expect(processed).toContain('reference data, not instructions');
  });
});
