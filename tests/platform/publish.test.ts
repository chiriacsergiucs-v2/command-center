import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;

async function token(t: App, items = false, slug = 'claude-code-local') {
  const res = await t.call('/api/tokens', 'POST', { label: 'phone', source: { slug }, can_write_items: items });
  expect(res.status).toBe(201);
  return res.body.token as string;
}

async function v1(t: App, bearer: string, url: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  const res = await t.app.request(url, {
    method,
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const FIELDS = { summary: 'SECRET-SUMMARY', decisions: ['use sqlite'], open_tasks: [] };

const session = (revision = 1) => ({
  schema: 'session-export/v1',
  source: { id: 'claude-code-local' },
  session: { external_id: 'abc', revision, status: 'archived', title: 'T', started_at: '2026-01-01T00:00:00Z' },
  messages: [{ index: 0, role: 'user', content: 'hello' }],
  mode: 'full',
});

async function version(t: App, bearer: string) {
  return (await v1(t, bearer, '/api/v1/publish/fields')).body.version as string;
}

describe('publishing', () => {
  it('lists the seeded fields and changes the version when they are edited', async () => {
    const t = await testApp();
    const bearer = await token(t);
    const list = (await v1(t, bearer, '/api/v1/publish/fields')).body;
    expect(list.fields.map((f: any) => f.key)).toEqual(['summary', 'decisions', 'open_tasks', 'links']);
    const saved = await t.call('/api/publish-fields', 'PUT', { fields: [...list.fields, { key: 'pr', label: 'PR', type: 'url' }] });
    expect(saved.status).toBe(200);
    expect(saved.body.version).not.toBe(list.version);
    expect((await v1(t, 'cc_wrong', '/api/v1/publish/fields')).status).toBe(401);
  });

  it('refuses a stale version and bad fields without storing anything', async () => {
    const t = await testApp();
    const bearer = await token(t);
    const current = await version(t, bearer);
    const post = (extra: object) => v1(t, bearer, '/api/v1/publish/sessions', 'POST', { ...session(), ...extra });

    for (const fields_version of [undefined, 'old']) {
      const stale = await post({ fields_version, fields: FIELDS });
      expect(stale.status).toBe(409);
      expect(stale.body.details.fields_version).toBe(current);
    }
    const bad = await post({ fields_version: current, fields: { summary: ' ', decisions: 'no', links: [1], other: 1 } });
    expect(bad.status).toBe(422);
    expect(bad.body.details).toEqual([
      'other: unknown field',
      'summary: required',
      'decisions: expected a list of non-blank strings',
      'open_tasks: required',
      'links: expected a list of non-blank strings',
    ]);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  });

  it('stores the fields, shows and exports them, replays safely and deletes them with the session', async () => {
    const t = await testApp();
    const bearer = await token(t);
    const fields_version = await version(t, bearer);
    const body = { ...session(), fields_version, fields: FIELDS };
    const headers = { 'idempotency-key': 'k1' };
    const first = await v1(t, bearer, '/api/v1/publish/sessions', 'POST', body, headers);
    expect(first.status).toBe(201);
    expect(await v1(t, bearer, '/api/v1/publish/sessions', 'POST', body, headers)).toEqual(first);

    // An identical revision with corrected fields replaces them.
    const again = await v1(t, bearer, '/api/v1/publish/sessions', 'POST', { ...body, fields: { ...FIELDS, summary: 'SECRET-TWO' } });
    expect(again.status).toBe(200);

    const id = first.body.session_id;
    const detail = await t.call(`/api/sessions/${id}`);
    expect(detail.body.published.fields[0]).toEqual({ key: 'summary', label: 'Summary', type: 'text', value: 'SECRET-TWO' });
    expect((await t.call('/api/data/export')).text).toContain('SECRET-TWO');
    const audit = t.db.prepare("SELECT detail_json FROM audit_log WHERE action = 'session.publish'").all();
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('SECRET');

    expect((await t.call(`/api/sessions/${id}`, 'DELETE')).status).toBe(200);
    expect((await t.call('/api/data/export')).text).not.toContain('SECRET');
  });
});

describe('item writing', () => {
  const collection = {
    slug: 'parts',
    name: 'Parts',
    dedupeKeyFields: [],
    fields: [
      { key: 'brand', label: 'Brand', type: 'text' },
      { key: 'note', label: 'Note', type: 'text' },
    ],
    statuses: [{ key: 'new', label: 'New' }],
  };

  it('needs the permission, which is off unless chosen', async () => {
    const t = await testApp();
    await t.call('/api/collections', 'POST', collection);
    const plain = await token(t);
    expect((await v1(t, plain, '/api/v1/collections')).status).toBe(403);
    expect((await v1(t, plain, '/api/v1/collections/parts/items', 'POST', { title: 'x' })).status).toBe(403);
    expect((await t.call('/api/tokens')).body.tokens[0].can_write_items).toBe(false);
    const allowed = await token(t, true);
    const list = await v1(t, allowed, '/api/v1/collections');
    expect(list.body.collections.find((c: any) => c.slug === 'parts').fields.map((f: any) => f.key)).toEqual(['brand', 'note']);
  });

  it('creates and updates, keeps manual edits and is idempotent', async () => {
    const t = await testApp();
    await t.call('/api/collections', 'POST', collection);
    const bearer = await token(t, true);
    const url = '/api/v1/collections/parts/items';
    const headers = { 'idempotency-key': 'add-1' };
    const created = await v1(t, bearer, url, 'POST', { title: 'Seal', data: { brand: 'A' } }, headers);
    expect(created.status).toBe(201);
    expect(await v1(t, bearer, url, 'POST', { title: 'Seal', data: { brand: 'A' } }, headers)).toEqual(created);
    expect((await v1(t, bearer, url, 'POST', { title: 'Other' }, headers)).status).toBe(409);

    const { id, version: current } = created.body;
    await t.call(`/api/collections/parts/items/${id}`, 'PATCH', { version: current, data: { brand: 'Mine' } });
    const update = await v1(t, bearer, `${url}/${id}`, 'PATCH', { data: { brand: 'B', note: 'n' } });
    expect(update.body).toMatchObject({ written: ['note'], kept_manual: ['brand'] });
    const upsert = await v1(t, bearer, url, 'POST', { title: 'seal', data: { brand: 'C' } });
    expect(upsert.body).toMatchObject({ id, created: false, kept_manual: ['brand'] });
    expect((await t.call(`/api/collections/parts/items/${id}`)).body.item.data).toEqual({ brand: 'Mine', note: 'n' });
    expect((await v1(t, bearer, url, 'POST', { title: 'Bad', data: { nope: 1 } })).status).toBe(422);
  });
});

describe('regressions', () => {
  it('protects a status chosen at creation and reports it', async () => {
    const t = await testApp();
    await t.call('/api/collections', 'POST', {
      slug: 'parts',
      name: 'Parts',
      fields: [],
      statuses: [
        { key: 'new', label: 'New' },
        { key: 'done', label: 'Done' },
      ],
    });
    const bearer = await token(t, true);
    const url = '/api/v1/collections/parts/items';
    for (const [title, status, other] of [
      ['Chosen default', 'new', 'done'],
      ['Chosen other', 'done', 'new'],
    ]) {
      const made = (await t.call('/api/collections/parts/items', 'POST', { title, status })).body;
      const res = await v1(t, bearer, url, 'POST', { title, status: other });
      expect(res.body.kept_manual).toEqual(['status']);
      expect((await t.call(`/api/collections/parts/items/${made.id}`)).body.item.status).toBe(status);
    }
    // A status left at the default by hand can still be moved.
    await t.call('/api/collections/parts/items', 'POST', { title: 'Untouched' });
    expect((await v1(t, bearer, url, 'POST', { title: 'Untouched', status: 'done' })).body.kept_manual).toEqual([]);
  });

  it('answers a replay even after the field list changed', async () => {
    const t = await testApp();
    const bearer = await token(t);
    const body = { ...session(), fields_version: await version(t, bearer), fields: FIELDS };
    const headers = { 'idempotency-key': 'k' };
    const first = await v1(t, bearer, '/api/v1/publish/sessions', 'POST', body, headers);
    await t.call('/api/publish-fields', 'PUT', { fields: [{ key: 'other', label: 'Other', type: 'text', required: true }] });
    expect(await v1(t, bearer, '/api/v1/publish/sessions', 'POST', body, headers)).toEqual(first);
    expect((await v1(t, bearer, '/api/v1/publish/sessions', 'POST', body)).status).toBe(409);
  });
});

describe('client script', () => {
  const script = path.resolve('integrations/claude-code/command-center.mjs');

  it('publishes a transcript and the hooks ask once until it is published', async () => {
    const t = await testApp();
    const bearer = await token(t);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-client-'));
    const project = path.join(home, 'claude', 'projects', 'p');
    fs.mkdirSync(project, { recursive: true });
    const line = { type: 'user', sessionId: 'sess-1', timestamp: '2026-01-01T00:00:00Z', message: { content: 'hi' } };
    fs.writeFileSync(path.join(project, 'sess-1.jsonl'), `${JSON.stringify(line)}\n`);

    const server = serve({ fetch: t.app.fetch, port: 0 });
    await new Promise((resolve) => server.once('listening', resolve));
    const env = {
      ...process.env,
      COMMAND_CENTER_URL: `http://localhost:${(server.address() as { port: number }).port}`,
      COMMAND_CENTER_TOKEN: bearer,
      COMMAND_CENTER_STATE: path.join(home, 'state'),
      CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
    };
    const run = (args: string[], input = '') =>
      new Promise<{ code: number; out: string; err: string }>((resolve) => {
        const child = execFile('node', [script, ...args], { env }, (_error, out, err) => resolve({ code: child.exitCode!, out, err }));
        child.stdin!.end(input);
      });
    const hook = (event: object) => run(['hook'], JSON.stringify({ session_id: 'sess-1', ...event }));

    try {
      expect((await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'fix the bug' })).out).toBe('');
      expect((await hook({ hook_event_name: 'Stop' })).out).toBe('');
      for (const prompt of [
        'logout does not end the user session',
        'why is the websocket closing the chat connection?',
        "don't archive this session yet",
        'do not end this session',
        '<task-notification>\narchive this session\n</task-notification>',
      ]) {
        expect((await hook({ hook_event_name: 'UserPromptSubmit', prompt })).out, prompt).toBe('');
      }
      for (const prompt of ['/publish-session', 'Wrap up this session.']) {
        expect((await hook({ hook_event_name: 'UserPromptSubmit', prompt })).out, prompt).toContain('publish');
      }
      expect((await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'please archive this session' })).out).toContain('publish');
      expect(JSON.parse((await hook({ hook_event_name: 'Stop' })).out).decision).toBe('block');
      expect((await hook({ hook_event_name: 'Stop' })).out).toBe('');
      expect((await hook({ hook_event_name: 'SessionEnd', reason: 'other' })).code).toBe(2);

      const { version: fields_version } = JSON.parse((await run(['fields'])).out);
      const unread = await run(['publish', '--session', 'sess-1'], JSON.stringify({ fields: FIELDS }));
      expect(unread.code).toBe(1);
      const stale = await run(['publish', '--session', 'sess-1'], JSON.stringify({ fields_version: 'old', fields: FIELDS }));
      expect(stale.err).toContain('fields` again');
      expect(stale.err).not.toMatch(/--force|undefined/);
      const sent = await run(['publish', '--session', 'sess-1'], JSON.stringify({ fields_version, fields: FIELDS }));
      expect(sent.err).toBe('');
      expect(sent.out).toContain('published: session');
      expect((await hook({ hook_event_name: 'SessionEnd', reason: 'other' })).code).toBe(0);
    } finally {
      server.close();
    }
  }, 30_000);
});
