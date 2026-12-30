import { serve } from '@hono/node-server';
import { backupIfDue } from './backup-schedule.js';
import { config } from './config.js';
import { openDb } from './db.js';
import { buildServer } from './server.js';

const db = openDb();
const { app, worker } = buildServer(db);
worker.start();
// Checked at start and hourly, so restarts cannot postpone the daily backup.
backupIfDue(db);
const backups = setInterval(() => backupIfDue(db), 3600 * 1000);

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => console.log(`listening on http://localhost:${info.port}`));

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
