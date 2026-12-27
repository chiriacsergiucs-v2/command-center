import { serve } from '@hono/node-server';
import { noAi } from './ai.js';
import { createApp } from './app.js';
import { collectionModules, seedWishlist } from './collections/index.js';
import { ingestionModules } from './ingestion/index.js';
import { config } from './config.js';
import { openDb } from './db.js';
import { createWorker } from './jobs.js';
import { promptModules } from './prompts/index.js';
import { ruleJobHandlers, ruleModules } from './rules/index.js';

const db = openDb();
const ai = noAi;
const modules = [...ingestionModules(db), ...collectionModules(db, ai), ...ruleModules(db, ai), ...promptModules(db, ai)];
const app = createApp(db, modules, (userId) => seedWishlist(db, userId));
const worker = createWorker(db, ruleJobHandlers(db, ai));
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
