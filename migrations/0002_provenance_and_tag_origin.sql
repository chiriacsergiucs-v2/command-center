-- Tags added in the app survive a new revision from the source; only 'source' tags are replaced.
ALTER TABLE session_tags ADD COLUMN origin TEXT NOT NULL DEFAULT 'source' CHECK (origin IN ('source','user'));

-- Where an execution's text came from, so deleting a session can remove its copies (R-12.9).
-- No foreign keys: deleteSession acts on these before the session row goes.
ALTER TABLE executions ADD COLUMN source_session_id TEXT;
CREATE INDEX executions_source_session ON executions(source_session_id);
CREATE INDEX executions_session ON executions(session_id);

CREATE TABLE execution_retrievals (
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  entry TEXT NOT NULL              -- the retrieved text exactly as placed in the input
);
CREATE INDEX execution_retrievals_session ON execution_retrievals(session_id);
