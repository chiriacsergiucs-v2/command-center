import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { config } from './config.js';
import { openDb } from './db.js';
import { createWorker } from './jobs.js';

const db = openDb();
const app = createApp(db);
const worker = createWorker(db, {});
worker.start();

const server = serve({ fetch: app.fetch, port: config.port }, (info) => console.log(`listening on http://localhost:${info.port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    worker.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
