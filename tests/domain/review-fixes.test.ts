import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { backupIfDue } from '../../src/server/backup-schedule.js';
import { config } from '../../src/server/config.js';
import { listBackups } from '../../src/server/data/index.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;

async function importSession(app: App, external: string, revision = 1, content = 'hello') {
  const res = await app.call('/api/import', 'POST', {
    schema: 'session-export/v1',
    source: { id: 'm' },
    session: { external_id: external, revision, status: 'active', started_at: '2026-07-01T10:00:00Z' },
    messages: [{ index: 0, role: 'user', content }],
    mode: 'full',
  });
  expect(res.status).toBeLessThan(300);
  await app.drain();
}

async function onlyRules(app: App) {
  for (const rule of (await app.call('/api/rules')).body.rules) await app.call(`/api/rules/${rule.id}/enabled`, 'PATCH', { enabled: false });
}

const matchAll = { type: 'exists', target: { kind: 'conversation' }, operator: 'exists' };

async function collectionWithRule(app: App, kind: 'add_item' | 'update_item' = 'add_item') {
  await onlyRules(app);
  const col = (
    await app.call('/api/collections', 'POST', {
      slug: 'c',
      name: 'C',
      dedupeKeyFields: [],
      fields: [
        { key: 'note', label: 'Note', type: 'text' },
        { key: 'other', label: 'Other', type: 'text' },
        { key: 'tags', label: 'Tags', type: 'multi_select', options: { values: ['a', 'b', 'c'] } },
      ],
      statuses: [
        { key: 'open', label: 'Open' },
        { key: 'done', label: 'Done' },
      ],
    })
  ).body;
  const rule = (
    await app.call('/api/rules', 'POST', {
      name: 'r',
      condition: matchAll,
      actions: [{ kind, collection: 'c', title: 'T', status: 'open', values: { note: 'auto', other: 'found', tags: ['a', 'b'] } }],
    })
  ).body;
  const items = async () => (await app.call(`/api/collections/${col.id}/items`)).body;
  const reprocess = async () => {
    expect((await app.call(`/api/rules/${rule.id}/reprocess`, 'POST', { filter: {} })).status).toBe(200);
    await app.drain();
  };
  return { col, rule, items, reprocess };
}

describe('hand edits win over automation (R-5.6, R-5.12)', () => {
  test('reprocessing keeps edited values, status and removed list entries, and records the finding once', async () => {
    const app = await testApp();
    const { col, items, reprocess } = await collectionWithRule(app);
    await importSession(app, 's1');
    const [item] = (await items()).items;
    const patched = await app.call(`/api/collections/${col.id}/items/${item.id}`, 'PATCH', {
      version: item.version,
      status: 'done',
      data: { note: 'my correction', other: null, tags: ['b'] },
      reviewed: true,
    });
    expect(patched.status).toBe(200);

    await reprocess();
    await reprocess();

    const after = await items();
    expect(after.total).toBe(1);
    expect(after.items[0].data).toEqual({ note: 'my correction', tags: ['b'] });
    expect(after.items[0].status).toBe('done');
    const detail = (await app.call(`/api/collections/${col.id}/items/${item.id}`)).body;
    const kept = detail.revisions.filter((r: any) => r.summary.startsWith('kept manual value'));
    expect(kept).toHaveLength(1);
    expect(kept[0].snapshot.finding).toEqual({ note: 'auto', other: 'found' });
  });

  test('an update_item run does not overwrite a hand edit', async () => {
    const app = await testApp();
    const { col, rule, items, reprocess } = await collectionWithRule(app);
    await importSession(app, 's1');
    const [item] = (await items()).items;
    await app.call(`/api/collections/${col.id}/items/${item.id}`, 'PATCH', { version: item.version, data: { note: 'mine' } });
    const current = (await app.call(`/api/rules/${rule.id}`)).body;
    expect(
      (
        await app.call(`/api/rules/${rule.id}`, 'PUT', {
          ...current,
          actions: [{ kind: 'update_item', collection: 'c', values: { note: 'newer', other: 'fresh' } }],
        })
      ).status,
    ).toBe(200);
    await reprocess();
    expect((await items()).items[0].data).toMatchObject({ note: 'mine', other: 'fresh' });
  });
});

describe('notifications', () => {
  test('can be listed and marked read, after which the same one recurs', async () => {
    const app = await testApp();
    await onlyRules(app);
    await app.call('/api/rules', 'POST', { name: 'n', condition: matchAll, actions: [{ kind: 'notify', title: 'Ping' }] });
    await importSession(app, 's1');
    const unread = async () => (await app.call('/api/notifications?unread=true')).body.notifications;
    const [first] = await unread();
    const widget = (await app.call('/api/dashboard')).body.widgets.find((w: any) => w.kind === 'notifications');
    expect(widget.data.entries[0]).toMatchObject({ title: 'Ping', notificationId: first.id });
    await importSession(app, 's1', 2, 'again');
    expect(await unread()).toHaveLength(1);

    expect((await app.call(`/api/notifications/${first.id}/read`, 'POST')).status).toBe(200);
    expect(await unread()).toHaveLength(0);
    expect((await app.call('/api/notifications/nope/read', 'POST')).status).toBe(404);
    await importSession(app, 's1', 3, 'and again');
    expect(await unread()).toHaveLength(1);
  });
});

describe('audit (R-12.6)', () => {
  test('component groups, saved views, dashboard layout and execution changes are recorded', async () => {
    const app = await testApp();
    const group = (await app.call('/api/component-groups', 'POST', { title: 'g', components: [] })).body.group;
    await app.call(`/api/component-groups/${group.id}`, 'PUT', { title: 'h', components: [] });
    await app.call(`/api/component-groups/${group.id}`, 'DELETE');
    const col = (await app.call('/api/collections')).body.collections[0].id;
    const view = (await app.call(`/api/collections/${col}/views`, 'POST', { name: 'v', layout: 'table', config: {} })).body;
    await app.call(`/api/collections/${col}/views/${view.id}`, 'PUT', { name: 'w', layout: 'table', config: {} });
    await app.call(`/api/collections/${col}/views/${view.id}`, 'DELETE');
    await app.call('/api/dashboard/layout', 'PUT', { widgets: [] });
    await app.call('/api/dashboard/layout', 'DELETE');
    const actions = (app.db.prepare('SELECT action FROM audit_log').all() as { action: string }[]).map((r) => r.action);
    for (const action of [
      'component_group.create',
      'component_group.update',
      'component_group.delete',
      'view.create',
      'view.update',
      'view.delete',
      'dashboard.layout_update',
      'dashboard.layout_reset',
    ])
      expect(actions).toContain(action);
  });
});

describe('automatic backup', () => {
  test('runs when the newest backup is older than 24 hours, not otherwise', async () => {
    const app = await testApp();
    const previous = config.dataDir;
    const dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
    (config as { dataDir: string }).dataDir = dir;
    try {
      expect(backupIfDue(app.db)).not.toBeNull();
      expect(backupIfDue(app.db)).toBeNull();
      expect(backupIfDue(app.db, Date.now() + 25 * 3600 * 1000)).not.toBeNull();
      expect(listBackups()).toHaveLength(2);
    } finally {
      (config as { dataDir: string }).dataDir = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
