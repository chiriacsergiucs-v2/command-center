import { expect, test } from 'vitest';
import { testApp } from '../helpers.js';

test('runs that waited for a key are queued again once when the key is saved (R-5.12)', async () => {
  const { db, call, drain } = await testApp();
  const imported = await call('/api/import', 'POST', {
    schema: 'session-export/v1',
    source: { id: 'test', label: 'test' },
    session: { external_id: 's1', revision: 1, status: 'active', started_at: '2026-01-01T00:00:00.000Z', tags: [] },
    messages: [{ index: 0, role: 'user', content: 'Which espresso machine under 1500 RON should I buy?' }],
    mode: 'full',
  });
  expect(imported.status).toBe(201);
  await drain();
  const runs = () =>
    db.prepare('SELECT run_no, status, error FROM rule_runs ORDER BY run_no').all() as { run_no: number; status: string; error: string | null }[];
  expect(runs()).toMatchObject([{ run_no: 0, status: 'skipped' }]);

  // No drain after saving: nothing may reach the network in this test.
  expect((await call('/api/anthropic/key', 'PUT', { key: 'sk-ant-test-0000000000' })).status).toBe(200);
  expect(runs()).toMatchObject([{ run_no: 0 }, { run_no: 1, status: 'queued' }]);
  await call('/api/anthropic/key', 'PUT', { key: 'sk-ant-test-1111111111' });
  expect(runs()).toHaveLength(2);
});
