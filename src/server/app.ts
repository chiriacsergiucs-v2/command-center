import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { ZodError } from 'zod';
import { type AuthEnv, authRoutes, requireAuth } from './auth.js';
import { config } from './config.js';
import type { Db } from './db.js';
import { AppError } from './errors.js';

export interface Module {
  /** Mounted under /api; protected modules require a signed-in user. */
  path: string;
  routes: Hono<AuthEnv>;
  public?: boolean;
}

export function createApp(db: Db, modules: Module[] = [], onFirstUser: (userId: string) => void = () => {}) {
  const app = new Hono<AuthEnv>();

  app.use(
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], objectSrc: ["'none'"], frameAncestors: ["'none'"] },
      referrerPolicy: 'same-origin',
    }),
  );
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 10 * 1024 * 1024,
      onError: () => {
        throw new AppError(413, 'Request body too large');
      },
    }),
  );

  app.onError((error, c) => {
    if (error instanceof AppError) return c.json({ error: error.message, details: error.details }, error.status);
    if (error instanceof ZodError) return c.json({ error: 'Invalid input', details: error.issues }, 422);
    // A request without a body cannot send bad JSON: there it is corrupt stored data, so log it.
    if (error instanceof SyntaxError && c.req.method !== 'GET') return c.json({ error: 'Invalid JSON' }, 400);
    if (String((error as { code?: string }).code ?? '').startsWith('SQLITE_CONSTRAINT')) return c.json({ error: 'Conflicts with existing data' }, 409);
    console.error('request failed', error.message);
    return c.json({ error: 'Internal error' }, 500);
  });

  app.get('/healthz', (c) => {
    db.prepare('SELECT 1').get();
    return c.json({ ok: true });
  });
  app.route('/api/auth', authRoutes(db, onFirstUser));

  for (const module of modules.filter((m) => m.public)) app.route(`/api/${module.path}`, module.routes);
  for (const module of modules.filter((m) => !m.public)) {
    const guarded = new Hono<AuthEnv>();
    guarded.use(requireAuth(db));
    guarded.route('/', module.routes);
    app.route(`/api/${module.path}`, guarded);
  }
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  const root = path.relative(process.cwd(), config.webDir);
  app.use('*', serveStatic({ root }));
  app.get('*', (c) => {
    const index = path.join(config.webDir, 'index.html');
    return fs.existsSync(index) ? c.html(fs.readFileSync(index, 'utf8')) : c.text('Web app not built. Run: pnpm build', 503);
  });
  return app;
}
