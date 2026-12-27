import { describe, expect, test } from 'vitest';
import { seedWishlist } from '../../src/server/collections/index.js';
import { testApp } from '../helpers.js';

type App = Awaited<ReturnType<typeof testApp>>;
const money = { currencies: ['RON', 'EUR'], defaultCurrency: 'RON' };
const definition = {
  slug: 'things',
  name: 'Things',
  dedupeKeyFields: ['brand', 'model'],
  fields: [
    { key: 'brand', label: 'Brand', type: 'text' },
    { key: 'model', label: 'Model', type: 'entity' },
    { key: 'notes', label: 'Notes', type: 'long_text' },
    { key: 'qty', label: 'Qty', type: 'number' },
    { key: 'price', label: 'Price', type: 'money', options: money },
    { key: 'bought', label: 'Bought', type: 'date' },
    { key: 'link', label: 'Link', type: 'url' },
    { key: 'kind', label: 'Kind', type: 'enum', options: { values: ['a', 'b'] } },
    { key: 'ok', label: 'OK', type: 'boolean' },
    { key: 'labels', label: 'Labels', type: 'multi_select', options: { values: ['x', 'y'] } },
    { key: 'related', label: 'Related', type: 'reference', options: { collection: 'things' } },
    {
      key: 'offers',
      label: 'Offers',
      type: 'list',
      options: {
        fields: [
          { key: 'retailer', label: 'R', type: 'text', required: true },
          { key: 'price', label: 'P', type: 'money', options: money },
        ],
      },
    },
  ],
  statuses: [
    { key: 'open', label: 'Open' },
    { key: 'closed', label: 'Closed', isTerminal: true },
  ],
};
const base = '/api/collections/things';
async function setup() {
  const app = await testApp();
  expect((await app.call('/api/collections', 'POST', definition)).status).toBe(201);
  return app;
}
const add = async (app: App, title: string, data: object = {}) => {
  const res = await app.call(`${base}/items`, 'POST', { title, data });
  expect(res.status).toBe(201);
  return res.body as { id: string; version: number; data: any; status: string };
};

describe('fields and validation (R-5.2)', () => {
  test('every field type stores a valid value; money takes the default currency', async () => {
    const app = await setup();
    const other = await add(app, 'Other');
    const data = {
      brand: 'Acme',
      model: 'M1',
      notes: 'long',
      qty: 2,
      price: { amount: 10 },
      bought: '2026-01-02',
      link: 'https://example.ro/p',
      kind: 'a',
      ok: false,
      labels: ['x'],
      related: other.id,
      offers: [{ retailer: 'eMAG', price: { amount: 9, currency: 'eur' } }],
    };
    const item = await add(app, 'Full', data);
    expect(item.data).toEqual({ ...data, price: { amount: 10, currency: 'RON' }, offers: [{ retailer: 'eMAG', price: { amount: 9, currency: 'EUR' } }] });
    expect(item.status).toBe('open');
  });

  test.each<[string, unknown]>([
    ['qty', '2'],
    ['price', { amount: -1 }],
    ['price', { amount: 1, currency: 'USD' }],
    ['bought', 'yesterday'],
    ['link', 'javascript:alert(1)'],
    ['kind', 'z'],
    ['ok', 'yes'],
    ['labels', ['z']],
    ['related', 'nope'],
    ['offers', [{ price: { amount: 1 } }]],
    ['offers', [{ retailer: 'r', extra: 1 }]],
    ['unknown', 'v'],
  ])('rejects %s = %j', async (key, value) => {
    const app = await setup();
    const res = await app.call(`${base}/items`, 'POST', { title: 't', data: { [key]: value } });
    expect(res.status).toBe(422);
    expect((await app.call(`${base}/items`)).body.total).toBe(0);
  });

  test('required fields, enum definitions and type changes are enforced; the schema is derived (R-5.3)', async () => {
    const app = await testApp();
    const bad = await app.call('/api/collections', 'POST', { slug: 'x', name: 'x', fields: [{ key: 'e', label: 'E', type: 'enum' }] });
    expect(bad.status).toBe(422);
    await app.call('/api/collections', 'POST', { slug: 'req', name: 'R', fields: [{ key: 'must', label: 'Must', type: 'text', required: true }] });
    expect((await app.call('/api/collections/req/items', 'POST', { title: 't' })).status).toBe(422);
    const schema = (await app.call('/api/collections/req')).body.extractionSchema;
    expect(schema.required).toEqual(['must']);
    expect(schema.properties.must.type).toBe('string');
    const changed = await app.call('/api/collections/req/fields', 'PUT', { fields: [{ key: 'must', label: 'Must', type: 'number' }] });
    expect(changed.status).toBe(409);
    expect((await app.call('/api/collections', 'POST', { slug: 'req', name: 'again' })).status).toBe(409);
  });
});

describe('editing, history, duplicates, export', () => {
  test('E17: a stale version gets 409 with the current state; history keeps actor and snapshots', async () => {
    const app = await setup();
    const item = await add(app, 'One', { qty: 1 });
    const patch = { version: 1, data: { qty: 2 }, status: 'closed' };
    expect((await app.call(`${base}/items/${item.id}`, 'PATCH', patch)).body.version).toBe(2);
    const stale = await app.call(`${base}/items/${item.id}`, 'PATCH', { version: 1, data: { qty: 3 } });
    expect(stale.status).toBe(409);
    expect(stale.body.details.current).toMatchObject({ version: 2, data: { qty: 2 } });
    const { revisions } = (await app.call(`${base}/items/${item.id}`)).body;
    expect(revisions.map((r: any) => [r.version, r.snapshot.data.qty, r.snapshot.status])).toEqual([
      [2, 2, 'closed'],
      [1, 1, 'open'],
    ]);
    expect(revisions[0].actor).toMatch(/^user:/);
  });

  test('duplicates are found by key and by near title; merge keeps history and sources (R-5.7)', async () => {
    const app = await setup();
    const a = await add(app, 'Acme Rocket Skates', { brand: 'Acme', model: 'R-1', labels: ['x'] });
    const b = await add(app, 'Skates again', { brand: 'ACME', model: 'r1', qty: 4, labels: ['y'] });
    const c = await add(app, 'Ergonomic standing desk 140');
    await add(app, 'Ergonomic standing desk 140 ');
    const { groups } = (await app.call(`${base}/duplicates`)).body;
    expect(groups.map((g: any) => g.items.length)).toEqual([2, 2]);
    expect(groups[0].reason).toBe('key');
    app.db.prepare("INSERT OR IGNORE INTO sources (id, slug, label, created_at) VALUES ('src','src','src','2026-01-01')").run();
    app.db
      .prepare(
        `INSERT INTO sessions (id, source_id, external_id, status, started_at, current_revision, current_hash, created_at, updated_at)
       VALUES ('sess','src','x','active','2026-01-01',1,'h','2026-01-01','2026-01-01')`,
      )
      .run();
    app.db.prepare("INSERT INTO item_sources (id, item_id, session_id, role, created_at) VALUES ('is1', ?, 'sess', 'origin', '2026-01-01')").run(b.id);
    const merged = await app.call(`${base}/items/${a.id}/merge`, 'POST', { loserId: b.id, version: a.version });
    expect(merged.body.data).toMatchObject({ brand: 'Acme', qty: 4, labels: ['x', 'y'] });
    const winner = (await app.call(`${base}/items/${a.id}`)).body;
    expect(winner.sources.map((s: any) => s.sessionId)).toEqual(['sess']);
    const loser = (await app.call(`${base}/items/${b.id}`)).body;
    expect(loser.item.mergedIntoId).toBe(a.id);
    expect(loser.revisions).toHaveLength(2);
    expect((await app.call(`${base}/items`)).body.items.map((i: any) => i.id)).not.toContain(b.id);
    expect((await app.call(`${base}/items/${a.id}/merge`, 'POST', { loserId: b.id })).status).toBe(409);
    expect((await app.call(`${base}/items/${c.id}/merge`, 'POST', { loserId: c.id })).status).toBe(422);
  });

  test('R-5.10: CSV neutralises formulas, quotes separators and respects filters; JSON too', async () => {
    const app = await setup();
    await add(app, '=HYPERLINK("http://evil")', { notes: '+1', brand: '-2', model: '@cmd', kind: 'a' });
    await add(app, 'plain, "quoted"', { kind: 'b', qty: -5 });
    const csv = (await app.call(`${base}/export?format=csv`)).text;
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv).toContain(",'+1,");
    expect(csv).toContain("'-2");
    expect(csv).toContain("'@cmd");
    expect(csv).toContain('"plain, ""quoted"""');
    expect(csv).toContain(',-5,');
    for (const cell of csv.split(/\r\n|,/)) expect(cell).not.toMatch(/^"?[=+@]/);
    const filters = encodeURIComponent(JSON.stringify([{ field: 'kind', op: 'eq', value: 'b' }]));
    const json = (await app.call(`${base}/export?format=json&filters=${filters}`)).body;
    expect(json.items.map((i: any) => i.title)).toEqual(['plain, "quoted"']);
    expect((await app.call(`${base}/export?format=csv&filters=${filters}`)).text).not.toContain('HYPERLINK');
  });

  test('R-5.4 / E15: sort, group and filter; currencies are never converted', async () => {
    const app = await setup();
    await add(app, 'cheap', { price: { amount: 5, currency: 'RON' } });
    await add(app, 'dear', { price: { amount: 500, currency: 'RON' } });
    await add(app, 'euro', { price: { amount: 50, currency: 'EUR' } });
    const sorted = (await app.call(`${base}/items?sort=price&dir=asc&groupBy=price`)).body;
    expect(sorted.items.map((i: any) => i.title)).toEqual(['euro', 'cheap', 'dear']);
    expect(sorted.groups.map((g: any) => g.key)).toEqual(['EUR', 'RON']);
    const filters = encodeURIComponent(JSON.stringify([{ field: 'price', op: 'gt', value: { amount: 10, currency: 'RON' } }]));
    expect((await app.call(`${base}/items?filters=${filters}`)).body.items.map((i: any) => i.title)).toEqual(['dear']);
  });

  test('saved views and custom statuses (R-5.4, R-5.5)', async () => {
    const app = await setup();
    const view = await app.call(`${base}/views`, 'POST', { name: 'Open', layout: 'cards', config: { filters: [], groupBy: 'status' } });
    expect(view.status).toBe(201);
    expect((await app.call(`${base}/views`)).body.views[0]).toMatchObject({ name: 'Open', layout: 'cards', config: { groupBy: 'status' } });
    await app.call(`${base}/statuses`, 'PUT', { statuses: [{ key: 'later', label: 'Later' }] });
    expect((await app.call(`${base}/items`, 'POST', { title: 't', status: 'open' })).status).toBe(422);
    expect((await add(app, 'n')).status).toBe('later');
  });
});

describe('wishlist (R-5.12)', () => {
  const list = async (app: App) => (await app.call('/api/collections')).body.collections as { id: string; slug: string }[];

  test('seeded once with its fields and enabled semantic rule; deleting it is permanent', async () => {
    const app = await testApp();
    seedWishlist(app.db);
    seedWishlist(app.db);
    expect((await list(app)).map((c) => c.slug)).toEqual(['wishlist']);
    const wishlist = (await app.call('/api/collections/wishlist')).body;
    expect(wishlist.fields.map((f: any) => f.key)).toEqual(
      expect.arrayContaining([
        'product_name',
        'category',
        'brand',
        'model',
        'price',
        'retailer',
        'product_link',
        'offers',
        'alternatives',
        'advantages',
        'disadvantages',
        'purchase_considerations',
        'research_date',
        'conversation_reference',
        'romania_relevant',
      ]),
    );
    expect(wishlist.dedupeKeyFields).toEqual(['brand', 'model']);
    const rules = (await app.call('/api/rules')).body.rules;
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ enabled: true, condition: { type: 'semantic' } });
    expect((await app.call('/api/collections/wishlist', 'DELETE')).status).toBe(200);
    seedWishlist(app.db);
    expect(await list(app)).toEqual([]);
    expect((await app.call('/api/rules')).body.rules[0].enabled).toBe(false);
  });

  test('copies from the template get their own slug and rules', async () => {
    const app = await testApp();
    const copy = await app.call('/api/collections/from-template', 'POST', { template: 'wishlist' });
    expect(copy.body.slug).toBe('wishlist-2');
    expect((await app.call('/api/collections/wishlist-2/rules')).body.rules).toHaveLength(1);
    expect((await app.call('/api/collections/from-template', 'POST', { template: 'constructor' })).status).toBe(404);
  });
});
