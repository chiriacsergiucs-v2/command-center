-- Identity and security
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Europe/Bucharest',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions_auth (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_encrypted BLOB,
  value_plain TEXT,
  updated_at TEXT NOT NULL,
  CHECK ((value_encrypted IS NULL) <> (value_plain IS NULL))
);
-- keys: anthropic_api_key (encrypted), monthly_spend_limit_usd, per_execution_token_cap, default_model

CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,              -- user id, 'token:<id>', 'system'
  action TEXT NOT NULL,             -- e.g. auth.login, token.revoke, item.update, session.delete
  entity_type TEXT,
  entity_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
-- append-only: triggers below forbid UPDATE and DELETE; PRAGMA recursive_triggers = ON so REPLACE cannot bypass them
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- Ingestion
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('project','repo','workspace')),
  name TEXT NOT NULL,
  UNIQUE (kind, name)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  title TEXT,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  repo_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  workspace_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  model TEXT,
  client_version TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  current_revision INTEGER NOT NULL CHECK (current_revision >= 1),
  current_hash TEXT NOT NULL,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, external_id)
);

CREATE TABLE session_revisions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  content_hash TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('full','patch')),
  message_count INTEGER NOT NULL,
  ingested_at TEXT NOT NULL,
  UNIQUE (session_id, revision)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  revision_id TEXT NOT NULL REFERENCES session_revisions(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL CHECK (idx >= 0),
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system','tool')),
  content TEXT NOT NULL,
  created_at TEXT,
  model TEXT,
  UNIQUE (session_id, idx)
);
-- messages rows keep a stable id and are updated in place; every earlier text is kept here
CREATE TABLE message_versions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (message_id, revision)
);

CREATE TABLE session_tags (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (session_id, tag)
);

CREATE TABLE ingest_events (
  id TEXT PRIMARY KEY,
  token_id TEXT REFERENCES api_tokens(id) ON DELETE SET NULL,
  idempotency_key TEXT,
  request_hash TEXT NOT NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('created','noop','conflict','rejected','manual_import')),
  response_json TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (token_id, idempotency_key)
);

-- Full-text search over messages, sessions, items, prompts (app-maintained copy)
CREATE VIRTUAL TABLE search_fts USING fts5(
  kind UNINDEXED, ref_id UNINDEXED, title, body,
  tokenize = 'unicode61 remove_diacritics 2'
);
-- kept in sync by application code in the same transaction as the row write

-- Rules
CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('session','execution','any')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  condition_json TEXT NOT NULL,          -- zod-validated tree
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE rule_versions (
  rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  definition_json TEXT NOT NULL,   -- condition tree and actions as saved
  created_at TEXT NOT NULL,
  PRIMARY KEY (rule_id, version)
);

CREATE TABLE rule_actions (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'add_item','extract_entities','update_item','categorize','summarize',
    'extract_decisions_requirements','unanswered_questions','aggregate',
    'trigger_rule','execute_prompt','notify')),
  config_json TEXT NOT NULL,
  deterministic INTEGER NOT NULL CHECK (deterministic IN (0,1)),
  UNIQUE (rule_id, position)
);

CREATE TABLE rule_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  rule_version INTEGER NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  session_revision INTEGER NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 3),
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','skipped')),
  result_json TEXT,
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  run_no INTEGER NOT NULL DEFAULT 0,   -- 0 = automatic; manual re-run or reprocess uses the next number
  UNIQUE (rule_id, rule_version, session_id, session_revision, run_no)   -- R-10.4
);

-- Collections
CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  extraction_instructions TEXT,
  is_template_seed INTEGER NOT NULL DEFAULT 0 CHECK (is_template_seed IN (0,1)),
  dedupe_key_fields TEXT NOT NULL DEFAULT '[]',   -- JSON array of field keys
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE collection_fields (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'text','long_text','number','money','date','url','enum','boolean','multi_select','reference','entity','list')),
  required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0,1)),
  options_json TEXT,              -- enum/multi_select values, money currencies
  position INTEGER NOT NULL,
  UNIQUE (collection_id, key)
);

CREATE TABLE collection_statuses (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  is_terminal INTEGER NOT NULL DEFAULT 0 CHECK (is_terminal IN (0,1)),
  UNIQUE (collection_id, key)
);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  status_id TEXT REFERENCES collection_statuses(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  data_json TEXT NOT NULL,          -- validated against collection_fields
  dedupe_key TEXT,
  merged_into_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  reviewed INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),   -- R-5.6
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (merged_into_id IS NULL OR merged_into_id <> id)
);
CREATE INDEX items_collection_dedupe ON items(collection_id, dedupe_key);

CREATE TABLE item_revisions (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  actor TEXT NOT NULL,               -- 'user:<id>' | 'rule_run:<id>' | 'execution:<id>' | 'merge'
  change_summary TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (item_id, version)
);

CREATE TABLE item_sources (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('origin','update','contradiction','research')),
  rule_run_id TEXT REFERENCES rule_runs(id) ON DELETE SET NULL,
  field_key TEXT,      -- which item field this source supports; null = whole item
  char_start INTEGER,
  char_end INTEGER,
  excerpt TEXT,
  source_deleted INTEGER NOT NULL DEFAULT 0 CHECK (source_deleted IN (0,1)),   -- E26
  created_at TEXT NOT NULL
);

-- Prompt Studio
CREATE TABLE prompts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT,
  favourite INTEGER NOT NULL DEFAULT 0 CHECK (favourite IN (0,1)),
  current_version INTEGER NOT NULL DEFAULT 1,
  is_template INTEGER NOT NULL DEFAULT 0 CHECK (is_template IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE prompt_tags (
  prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (prompt_id, tag)
);

CREATE TABLE prompt_versions (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,                -- prompt text with {{variables}}
  protected_spans_json TEXT NOT NULL DEFAULT '[]',   -- [{start,end,reason}]
  variables_json TEXT NOT NULL DEFAULT '[]',
  parent_version INTEGER,
  change_summary TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (prompt_id, version)
);

CREATE TABLE snippets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (
    'objective','role','instruction','constraint','quality_gate','execution_flow',
    'loop_callback','output_contract','validation_rule','reporting_requirement')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  parameters_json TEXT NOT NULL DEFAULT '[]',
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Composition belongs to a prompt version, so rollback restores it. When a version has composition
-- items, prompt_versions.body is the assembled snapshot; otherwise body is the edited text itself.
CREATE TABLE component_groups (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  components_json TEXT NOT NULL,   -- reusable group, copied into a composition on insert
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE snippet_versions (
  snippet_id TEXT NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  parameters_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  PRIMARY KEY (snippet_id, version)
);

CREATE TABLE prompt_composition_items (
  id TEXT PRIMARY KEY,
  prompt_version_id TEXT NOT NULL REFERENCES prompt_versions(id) ON DELETE CASCADE,
  parent_item_id TEXT REFERENCES prompt_composition_items(id) ON DELETE CASCADE,  -- children of a group or conditional
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('snippet','text','group','template','conditional')),
  ref_id TEXT,                       -- snippet / group / nested prompt id
  inline_text TEXT,
  condition_expr TEXT,               -- e.g. "lang == 'ro'"; null unless conditional
  requires_item_id TEXT REFERENCES prompt_composition_items(id) ON DELETE SET NULL,
  UNIQUE (prompt_version_id, parent_item_id, position)
);

-- Preprocessing and executions
CREATE TABLE pipelines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('pre','post')),
  trigger TEXT CHECK (trigger IN ('ingest','execution_completed','manual')),   -- post stage only
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE pipeline_steps (
  id TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'inject_context','apply_snippet','resolve_variables','retrieve_sessions',
    'retrieve_collection','enforce_mandatory','optimise_structure','remove_redundant',
    'validate_completeness','project_rules',
    'evaluate','extract','update_collections','structured_output','follow_ups',
    'detect_incomplete','summarise','compare_outputs','trigger_prompt','create_record')),
  config_json TEXT NOT NULL,
  uses_ai INTEGER NOT NULL DEFAULT 0 CHECK (uses_ai IN (0,1)),
  UNIQUE (pipeline_id, position)
);

CREATE TABLE executions (
  id TEXT PRIMARY KEY,
  prompt_id TEXT REFERENCES prompts(id) ON DELETE SET NULL,
  prompt_version INTEGER,
  parent_execution_id TEXT REFERENCES executions(id) ON DELETE SET NULL,
  pipeline_id TEXT REFERENCES pipelines(id) ON DELETE SET NULL,
  model TEXT NOT NULL,
  params_json TEXT NOT NULL,
  original_input TEXT NOT NULL,
  processed_input TEXT NOT NULL,
  transform_log_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled','refused')),
  stop_reason TEXT,
  refusal_category TEXT,
  output_text TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros INTEGER NOT NULL DEFAULT 0,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE execution_messages (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  UNIQUE (execution_id, idx)
);

CREATE TABLE api_usage (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('execution','rule_ai','summary','query','classification','preprocess','postprocess','key_test')),
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros INTEGER NOT NULL,
  job_id TEXT,
  execution_id TEXT
);

CREATE TABLE price_table (
  model TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  input_per_mtok_usd_micros INTEGER NOT NULL CHECK (input_per_mtok_usd_micros >= 0),
  output_per_mtok_usd_micros INTEGER NOT NULL CHECK (output_per_mtok_usd_micros >= 0),
  cache_read_per_mtok_usd_micros INTEGER NOT NULL DEFAULT 0,
  cache_write_per_mtok_usd_micros INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (model, effective_from)
);

-- Jobs
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN (
    'process_session','run_rule','run_pipeline','model_call','execute_prompt','reprocess','aggregate','export','backup','notify')),
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','dead')),
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL CHECK (max_attempts >= 1),
  run_after TEXT NOT NULL,
  lease_until TEXT,
  last_error TEXT,
  parent_job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 3),
  lineage_json TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT UNIQUE,            -- R-10.4 for process-level jobs
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX jobs_claim ON jobs(status, run_after);

CREATE TABLE job_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT CHECK (outcome IN ('succeeded','failed','timeout','cancelled')),
  error TEXT,
  UNIQUE (job_id, attempt)
);

-- Notifications
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  target_ref TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);

-- Cross-session knowledge (section 11)
CREATE TABLE entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('product','organisation','person','topic','technology','other')),
  canonical_name TEXT NOT NULL,
  merged_into_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
  UNIQUE (kind, canonical_name)
);

CREATE TABLE entity_aliases (
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  PRIMARY KEY (entity_id, alias)
);

CREATE TABLE claims (
  id TEXT PRIMARY KEY,
  subject_entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL,
  predicate TEXT NOT NULL,
  value_text TEXT NOT NULL,
  value_num REAL,
  observed_at TEXT NOT NULL,
  rule_run_id TEXT REFERENCES rule_runs(id) ON DELETE SET NULL,
  execution_id TEXT REFERENCES executions(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'asserted' CHECK (status IN ('asserted','superseded','disputed')),
  created_at TEXT NOT NULL
);

CREATE TABLE claim_sources (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  char_start INTEGER,
  char_end INTEGER,
  excerpt TEXT,
  source_deleted INTEGER NOT NULL DEFAULT 0 CHECK (source_deleted IN (0,1))
);

CREATE TABLE contradictions (
  claim_a_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  claim_b_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  detected_at TEXT NOT NULL,
  PRIMARY KEY (claim_a_id, claim_b_id),
  CHECK (claim_a_id < claim_b_id)
);

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','decided','reversed')),
  decided_claim_id TEXT REFERENCES claims(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE knowledge_gaps (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('collection','topic','entity')),
  scope_ref TEXT NOT NULL,
  description TEXT NOT NULL,
  detected_at TEXT NOT NULL,
  resolved_at TEXT
);

-- Results of actions and postprocessing
CREATE TABLE knowledge_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('summary','category','requirement','open_question','follow_up',
    'incomplete_requirement','evaluation','comparison','structured_output','knowledge')),
  body TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  char_start INTEGER,
  char_end INTEGER,
  excerpt TEXT,
  rule_run_id TEXT REFERENCES rule_runs(id) ON DELETE SET NULL,
  execution_id TEXT REFERENCES executions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE pipeline_runs (
  id TEXT PRIMARY KEY,
  pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  session_revision INTEGER,
  execution_id TEXT REFERENCES executions(id) ON DELETE CASCADE,
  run_no INTEGER NOT NULL DEFAULT 0,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 3),
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','skipped')),
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  UNIQUE (pipeline_id, session_id, session_revision, run_no)
);

CREATE TABLE saved_views (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  layout TEXT NOT NULL CHECK (layout IN ('table','cards','list')),
  config_json TEXT NOT NULL,   -- filters, sort, group-by, columns
  UNIQUE (collection_id, name)
);

CREATE TABLE collection_rules (
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id, rule_id)
);

-- Dashboard
CREATE TABLE dashboard_widgets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  grid_x INTEGER NOT NULL,
  grid_y INTEGER NOT NULL,
  grid_w INTEGER NOT NULL CHECK (grid_w BETWEEN 1 AND 12),
  grid_h INTEGER NOT NULL CHECK (grid_h >= 1),
  position INTEGER NOT NULL,
  UNIQUE (user_id, position)
);
