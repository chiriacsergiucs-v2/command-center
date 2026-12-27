import { Hono } from 'hono';
import type { AiProvider } from '../ai.js';
import type { Module } from '../app.js';
import type { AuthEnv } from '../auth.js';
import type { Db } from '../db.js';
import { editorRoutes } from './editor.js';
import { promptRoutes } from './library.js';
import { preprocessingRoutes } from './pipelines.js';
import { ensureDefaultPipeline } from './preprocess.js';
import { groupRoutes, snippetRoutes } from './snippets.js';

export { type PreprocessInput, preprocess } from './preprocess.js';
export { assembleVersion } from './store.js';

export function promptModules(db: Db, ai: AiProvider): Module[] {
  ensureDefaultPipeline(db);
  const prompts = new Hono<AuthEnv>();
  prompts.route('/', editorRoutes(db, ai));
  prompts.route('/', promptRoutes(db));
  return [
    { path: 'prompts', routes: prompts },
    { path: 'snippets', routes: snippetRoutes(db) },
    { path: 'component-groups', routes: groupRoutes(db) },
    { path: 'preprocessing', routes: preprocessingRoutes(db, ai) },
  ];
}
