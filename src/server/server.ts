import { pollBatches } from './anthropic/batch.js';
import { anthropicAi } from './anthropic/provider.js';
import { anthropicModules } from './anthropic/routes.js';
import { createApp } from './app.js';
import { collectionModules, seedWishlist } from './collections/index.js';
import { dashboardModules } from './dashboard/index.js';
import { dataModules } from './data/index.js';
import type { Db } from './db.js';
import { executionModules } from './executions/routes.js';
import { executePromptHandler } from './executions/service.js';
import { ingestionModules } from './ingestion/index.js';
import { tokenAuth } from './ingestion/token-auth.js';
import { insightModules } from './insights/index.js';
import { createWorker } from './jobs.js';
import { pipelineHandler, postprocessingModules, triggerPipelines } from './postprocessing/index.js';
import { promptModules } from './prompts/index.js';
import { publishModules, seedPublishFields } from './publish/index.js';
import { createHandlers } from './rules/engine.js';
import { ruleModules } from './rules/index.js';

/** Wires every module over one database. Used by the entry point and by the tests. */
export function buildServer(db: Db) {
  const ai = anthropicAi(db);
  // One rate limit per token across every token-authenticated route.
  const authenticate = tokenAuth(db);
  const modules = [
    ...ingestionModules(db, authenticate),
    ...publishModules(db, authenticate),
    ...collectionModules(db, ai),
    ...ruleModules(db, ai),
    ...promptModules(db, ai),
    ...dataModules(db),
    ...dashboardModules(db),
    ...insightModules(db, ai),
    ...anthropicModules(db),
    ...executionModules(db, ai),
    ...postprocessingModules(db),
  ];
  const app = createApp(db, modules, (userId) => {
    seedWishlist(db, userId);
    seedPublishFields(db);
  });
  const rules = createHandlers(db, ai);
  const worker = createWorker(
    db,
    {
      ...rules,
      // Each new session revision goes to the rules and then to the postprocessing pipelines.
      async process_session(job) {
        await rules.process_session!(job);
        const { sessionId, revision } = job.payload as { sessionId: string; revision: number };
        triggerPipelines(db, job, sessionId, revision);
      },
      execute_prompt: executePromptHandler(db, ai),
      run_pipeline: pipelineHandler(db, ai),
    },
    () => pollBatches(db),
  );
  return { app, worker };
}
