import { serve } from '@hono/node-server';
import { anthropicAi } from './anthropic/provider.js';
import { anthropicModules } from './anthropic/routes.js';
import { executionModules } from './executions/routes.js';
import { executePromptHandler } from './executions/service.js';
import { pipelineHandler, postprocessingModules, triggerPipelines } from './postprocessing/index.js';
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
const ai = anthropicAi(db);
const modules = [...ingestionModules(db), ...collectionModules(db, ai), ...ruleModules(db, ai), ...promptModules(db, ai), ...dataModules(db), ...dashboardModules(db), ...insightModules(db, ai), ...anthropicModules(db), ...executionModules(db, ai), ...postprocessingModules(db)];
const app = createApp(db, modules, (userId) => seedWishlist(db, userId));
const rules = ruleJobHandlers(db, ai);
const worker = createWorker(db, {
  ...rules,
  // Each new session revision goes to the rules and then to the postprocessing pipelines.
  async process_session(job) {
    await rules.process_session!(job);
    const { sessionId, revision } = job.payload as { sessionId: string; revision: number };
    triggerPipelines(db, job, sessionId, revision);
  },
  execute_prompt: executePromptHandler(db, ai),
  run_pipeline: pipelineHandler(db, ai),
});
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
