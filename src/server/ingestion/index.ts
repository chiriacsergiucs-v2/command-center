import type { Module } from '../app.js';
import type { Db } from '../db.js';
import { importRoutes } from './import.js';
import { ingestRoutes } from './ingest-routes.js';
import { processingRoutes } from './processing.js';
import { sessionRoutes } from './sessions.js';
import { tokenAuth } from './token-auth.js';
import { tokenRoutes } from './tokens.js';

export { type IngestActor, type IngestResult, ingestSession } from './ingest.js';

export function ingestionModules(db: Db, authenticate = tokenAuth(db)): Module[] {
  return [
    { path: 'v1/ingest', routes: ingestRoutes(db, authenticate), public: true },
    { path: 'sessions', routes: sessionRoutes(db) },
    { path: 'tokens', routes: tokenRoutes(db) },
    { path: 'import', routes: importRoutes(db) },
    { path: 'jobs', routes: processingRoutes(db) },
  ];
}
