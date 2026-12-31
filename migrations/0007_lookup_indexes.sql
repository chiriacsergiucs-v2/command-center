-- search_fts cannot index kind and ref_id, so removing one document scanned all of it: keep its rowid here.
CREATE TABLE search_rows (
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  fts_rowid INTEGER NOT NULL,
  PRIMARY KEY (kind, ref_id, fts_rowid)
) WITHOUT ROWID;
INSERT INTO search_rows (kind, ref_id, fts_rowid) SELECT kind, ref_id, rowid FROM search_fts;

CREATE INDEX claims_by_subject ON claims (subject_entity_id);
CREATE INDEX claims_by_execution ON claims (execution_id);
CREATE INDEX knowledge_records_by_execution ON knowledge_records (execution_id);
CREATE INDEX execution_retrievals_by_execution ON execution_retrievals (execution_id);
CREATE INDEX executions_by_parent ON executions (parent_execution_id);
CREATE INDEX ingest_events_by_session ON ingest_events (session_id);
CREATE INDEX pipeline_runs_by_session ON pipeline_runs (session_id);
CREATE INDEX pipeline_runs_by_execution ON pipeline_runs (execution_id);
CREATE INDEX api_usage_by_time ON api_usage (at);
CREATE INDEX audit_log_by_time ON audit_log (at);
CREATE INDEX sessions_by_start ON sessions (started_at);
