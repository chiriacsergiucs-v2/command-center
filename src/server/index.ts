import { serve } from '@hono/node-server';
import { config } from './config.js';
import { createBackup } from './data/index.js';
import { openDb } from './db.js';
import { buildServer } from './server.js';

const db = openDb();
const { app, worker } = buildServer(db);
worker.start();
const backups = setInterval(() => createBackup(db), 24 * 3600 * 1000);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => console.log(`listening on http://localhost:${info.port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    worker.stop();
    clearInterval(backups);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
