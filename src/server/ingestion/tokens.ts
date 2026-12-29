import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { sourceSlugSchema } from '../../shared/session-export.js';
import { audit } from '../audit.js';
import type { AuthEnv } from '../auth.js';
import { type Db, newId, now, sha256 } from '../db.js';
import { notFound } from '../errors.js';

const createBody = z.object({
  label: z.string().trim().min(1).max(100),
  source: z.object({ slug: sourceSlugSchema, label: z.string().trim().max(200).optional() }),
  /** Chosen at creation and not changeable afterwards. */
  can_write_items: z.boolean().default(false),
});

export function tokenRoutes(db: Db) {
  const app = new Hono<AuthEnv>();

  app.get('/', (c) =>
    c.json({
      tokens: (
        db
          .prepare(
            `SELECT t.id, t.label, s.slug AS source, s.label AS source_label, t.can_write_items, t.created_at, t.revoked_at, t.last_used_at
           FROM api_tokens t JOIN sources s ON s.id = t.source_id ORDER BY t.id DESC`,
          )
          .all() as { can_write_items: number }[]
      ).map((t) => ({ ...t, can_write_items: t.can_write_items === 1 })),
    }),
  );

  app.post('/', async (c) => {
    const body = createBody.parse(await c.req.json());
    const token = `cc_${randomBytes(32).toString('base64url')}`;
    const id = newId();
    const at = now();
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO sources (id, slug, label, created_at) VALUES (?,?,?,?)').run(
        newId(),
        body.source.slug,
        body.source.label || body.source.slug,
        at,
      );
      const source = db.prepare('SELECT id FROM sources WHERE slug = ?').get(body.source.slug) as { id: string };
      db.prepare('INSERT INTO api_tokens (id, source_id, label, token_hash, can_write_items, created_at) VALUES (?,?,?,?,?,?)').run(
        id,
        source.id,
        body.label,
        sha256(token),
        Number(body.can_write_items),
        at,
      );
      audit(db, c.get('userId'), 'token.create', 'api_token', id, { source: body.source.slug, can_write_items: body.can_write_items });
    })();
    // The only time the token is ever returned.
    return c.json({ id, token, label: body.label, source: body.source.slug, can_write_items: body.can_write_items, created_at: at }, 201);
  });

  app.delete('/:id', (c) => {
    const id = c.req.param('id');
    db.transaction(() => {
      if (!db.prepare('SELECT 1 FROM api_tokens WHERE id = ?').get(id)) throw notFound('Token');
      const revoked = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), id).changes === 1;
      if (revoked) audit(db, c.get('userId'), 'token.revoke', 'api_token', id);
    })();
    return c.json({ ok: true });
  });

  return app;
}
