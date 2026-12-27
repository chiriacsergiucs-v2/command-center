import { openDb } from '../src/server/db.js';
import { buildServer } from '../src/server/server.js';

/** A full application over an in-memory database, signed in as the owner. */
export async function testApp() {
  const db = openDb(':memory:');
  const { app, worker } = buildServer(db);
  const setup = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', password: 'correct-horse-battery' }),
  });
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!;
  const { csrfToken } = (await setup.json()) as { csrfToken: string };

  async function call<T = any>(path: string, method = 'GET', body?: unknown) {
    const response = await app.request(path, {
      method,
      headers: { cookie, 'x-csrf-token': csrfToken, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : undefined;
    return { status: response.status, body: json as T, text };
  }

  /** Runs queued jobs until none is due. */
  async function drain(): Promise<void> {
    for (let i = 0; i < 500 && (await worker.runNext()); i++);
  }

  return { db, app, worker, call, drain, cookie, csrfToken };
}
