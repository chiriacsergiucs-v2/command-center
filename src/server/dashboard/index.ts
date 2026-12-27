import { Hono } from 'hono';
import { z } from 'zod';
import type { Module } from '../app.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, newId, now } from '../db.js';
import { notFound } from '../errors.js';
import { actionableInsights } from '../insights/data.js';
import { type WidgetConfig, type WidgetKind, widgetData, widgetKinds } from './widgets.js';

/** Stored when the user removed every widget, so the default does not come back. */
const EMPTY = 'none';

const widgetSchema = z.object({
  id: z.string().max(60).optional(),
  kind: z.enum(widgetKinds),
  config: z
    .object({
      rows: z.number().int().min(1).max(50).optional(),
      collectionId: z.string().max(60).optional(),
      status: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'refused']).optional(),
      favouritesOnly: z.boolean().optional(),
    })
    .default({}),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(4),
});
type Widget = z.infer<typeof widgetSchema>;

const defaults: [WidgetKind, number, number][] = [
  ['notifications', 12, 2],
  ['insights', 6, 2],
  ['new_items', 6, 2],
  ['recent_sessions', 6, 2],
  ['failures', 6, 2],
  ['collection_summary', 4, 2],
  ['pending_reviews', 4, 2],
  ['saved_prompts', 4, 2],
  ['recent_activity', 6, 2],
  ['executions', 6, 2],
  ['api_usage', 12, 2],
];
const defaultLayout = (): Widget[] => defaults.map(([kind, w, h]) => ({ id: `default-${kind}`, kind, config: {}, w, h }));

export function dashboardModules(db: Db): Module[] {
  const app = new Hono<AuthEnv>();

  const layout = (userId: string): Widget[] => {
    const rows = db
      .prepare('SELECT id, kind, config_json, grid_w AS w, grid_h AS h FROM dashboard_widgets WHERE user_id = ? ORDER BY position')
      .all(userId) as { id: string; kind: string; config_json: string; w: number; h: number }[];
    if (rows.length === 0) return defaultLayout();
    return rows
      .filter((r) => (widgetKinds as readonly string[]).includes(r.kind))
      .map(({ config_json, ...r }) => ({ ...r, kind: r.kind as WidgetKind, config: JSON.parse(config_json) as WidgetConfig }));
  };

  const view = (userId: string) => {
    let cached: ReturnType<typeof actionableInsights> | undefined;
    const actionable = () => (cached ??= actionableInsights(db));
    return {
      widgets: layout(userId).map((w) => ({ ...w, data: widgetData(db, userId, w.kind, w.config, actionable) })),
      collections: db.prepare('SELECT id, name FROM collections ORDER BY name').all(),
    };
  };

  const save = (userId: string, widgets: Widget[]) =>
    db.transaction(() => {
      db.prepare('DELETE FROM dashboard_widgets WHERE user_id = ?').run(userId);
      const insert = db.prepare(
        'INSERT INTO dashboard_widgets (id, user_id, kind, config_json, grid_x, grid_y, grid_w, grid_h, position) VALUES (?,?,?,?,?,?,?,?,?)',
      );
      if (widgets.length === 0) insert.run(newId(), userId, EMPTY, '{}', 0, 0, 1, 1, 0);
      // Order is the truth; x and y record where a 12-column flow puts each widget.
      let x = 0;
      let y = 0;
      let rowHeight = 0;
      const used = new Set<string>();
      widgets.forEach((widget, position) => {
        if (x + widget.w > 12) {
          x = 0;
          y += rowHeight;
          rowHeight = 0;
        }
        const mine =
          widget.id && !/^(default|new)-/.test(widget.id) && !used.has(widget.id) && !db.prepare('SELECT 1 FROM dashboard_widgets WHERE id = ?').get(widget.id);
        const id = mine ? widget.id! : newId();
        used.add(id);
        insert.run(id, userId, widget.kind, JSON.stringify(widget.config), x, y, widget.w, widget.h, position);
        x += widget.w;
        rowHeight = Math.max(rowHeight, widget.h);
      });
    })();

  app.get('/', (c) => c.json(view(c.get('userId'))));
  app.put('/layout', async (c) => {
    const { widgets } = z.object({ widgets: z.array(widgetSchema).max(40) }).parse(await c.req.json());
    save(c.get('userId'), widgets);
    audit(db, c.get('userId'), 'dashboard.layout_update', 'dashboard');
    return c.json(view(c.get('userId')));
  });
  app.delete('/layout', (c) => {
    db.prepare('DELETE FROM dashboard_widgets WHERE user_id = ?').run(c.get('userId'));
    audit(db, c.get('userId'), 'dashboard.layout_reset', 'dashboard');
    return c.json(view(c.get('userId')));
  });

  const notifications = new Hono<AuthEnv>();
  notifications.get('/', (c) => {
    const { unread, limit } = z
      .object({ unread: z.enum(['true', 'false']).default('false'), limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(c.req.query());
    const rows = db
      .prepare(
        `SELECT id, kind, title, body, target_ref AS target, read_at AS readAt, created_at AS createdAt FROM notifications
       WHERE user_id = ? ${unread === 'true' ? 'AND read_at IS NULL' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(c.get('userId'), limit);
    return c.json({ notifications: rows });
  });
  notifications.post('/:id/read', (c) => {
    const changed = db
      .prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?')
      .run(now(), c.req.param('id'), c.get('userId')).changes;
    if (!changed) throw notFound('Notification');
    return c.json({ ok: true });
  });

  return [
    { path: 'dashboard', routes: app },
    { path: 'notifications', routes: notifications },
  ];
}
