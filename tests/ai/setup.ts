import { afterAll, beforeEach } from 'vitest';
import { testApp } from '../helpers.js';
import { fakeAnthropic, type MessageBody } from './fake-anthropic.js';

export const KEY = 'sk-ant-test-0123456789abcdefSECRET';

/** Starts the fake API for one test file. */
export async function startFake() {
  const fake = await fakeAnthropic();
  process.env.ANTHROPIC_BASE_URL = fake.url;
  beforeEach(() => fake.reset());
  afterAll(() => fake.close());
  return fake;
}

export async function app(options: { key?: boolean } = {}) {
  const t = await testApp();
  if (options.key !== false) {
    const saved = await t.call('/api/anthropic/key', 'PUT', { key: KEY });
    if (saved.status !== 200) throw new Error(saved.text);
  }

  /** POSTs to an execution stream and returns the parsed server-sent events. */
  async function stream(path: string, body: unknown) {
    const res = await t.call(path, 'POST', body);
    const events = res.text
      .split('\n\n')
      .filter(Boolean)
      .map((block) => {
        const field = (name: string) =>
          block
            .split('\n')
            .find((l) => l.startsWith(`${name}: `))
            ?.slice(name.length + 2) ?? '';
        return { event: field('event'), data: JSON.parse(field('data') || 'null') as any };
      });
    return { status: res.status, body: res.body as any, events, execution: events.find((e) => e.event === 'done')?.data.execution };
  }

  /** Pushes one session through the public ingestion API with a fresh token. */
  let token: string | undefined;
  async function ingest(external: string, messages: { role: string; content: string }[], revision = 1, title = external) {
    token ??= (await t.call('/api/tokens', 'POST', { label: 'ci', source: { slug: 'claude-code' } })).body.token as string;
    const res = await t.app.request('/api/v1/ingest/sessions', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'session-export/v1',
        source: { id: 'claude-code' },
        session: { external_id: external, revision, status: 'active', title, started_at: '2026-07-01T10:00:00.000Z' },
        messages: messages.map((m, index) => ({ index, ...m })),
        mode: 'full',
      }),
    });
    const body = (await res.json()) as { session_id: string; error?: string };
    if (res.status >= 300) throw new Error(body.error);
    return body.session_id;
  }

  const rows = <T = any>(sql: string, ...args: unknown[]) => t.db.prepare(sql).all(...args) as T[];

  return { ...t, stream, ingest, rows };
}

/** The wishlist rule runs on everything and needs the model; tests of other rules switch it off. */
export async function disableSeededRules(call: (path: string, method?: string, body?: unknown) => Promise<{ body: any }>) {
  for (const rule of (await call('/api/rules')).body.rules) await call(`/api/rules/${rule.id}/enabled`, 'PATCH', { enabled: false });
}

export const userText = (body: MessageBody) =>
  body.messages
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .join('\n');
