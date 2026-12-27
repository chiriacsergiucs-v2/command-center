import { serve } from '@hono/node-server';
import { noAi } from './ai.js';
import { createApp } from './app.js';
import { createBackup, dataModules } from './data/index.js';
import { collectionModules, seedWishlist } from './collections/index.js';
import { ingestionModules } from './ingestion/index.js';
import { config } from './config.js';
import { openDb } from './db.js';
import { dashboardModules } from './dashboard/index.js';
import { insightModules } from './insights/index.js';
import { createWorker } from './jobs.js';
import { promptModules } from './prompts/index.js';
import { ruleJobHandlers, ruleModules } from './rules/index.js';

const db = openDb();
const ai = noAi;
const modules = [...ingestionModules(db), ...collectionModules(db, ai), ...ruleModules(db, ai), ...promptModules(db, ai), ...dataModules(db), ...dashboardModules(db), ...insightModules(db, ai)];
const app = createApp(db, modules, (userId) => seedWishlist(db, userId));
const worker = createWorker(db, ruleJobHandlers(db, ai));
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
