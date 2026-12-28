-- How a call was saved: answered from the result cache (costs nothing) or sent as a batch (half price).
ALTER TABLE api_usage ADD COLUMN cached INTEGER NOT NULL DEFAULT 0;
ALTER TABLE api_usage ADD COLUMN batch INTEGER NOT NULL DEFAULT 0;

-- A second price tier for long prompts: a request whose whole prompt is over the threshold pays it.
ALTER TABLE price_table ADD COLUMN long_prompt_over_tokens INTEGER;
ALTER TABLE price_table ADD COLUMN long_input_per_mtok_usd_micros INTEGER;
ALTER TABLE price_table ADD COLUMN long_output_per_mtok_usd_micros INTEGER;
ALTER TABLE price_table ADD COLUMN long_cache_read_per_mtok_usd_micros INTEGER;
ALTER TABLE price_table ADD COLUMN long_cache_write_per_mtok_usd_micros INTEGER;
UPDATE price_table SET long_prompt_over_tokens = 100000, long_input_per_mtok_usd_micros = 500000, long_output_per_mtok_usd_micros = 2500000,
  long_cache_read_per_mtok_usd_micros = 50000, long_cache_write_per_mtok_usd_micros = 625000
  WHERE model = 'claude-haiku-5-5';
-- The seeded cache-read price of Opus 5.5 was twice the published one.
UPDATE price_table SET cache_read_per_mtok_usd_micros = 200000
  WHERE model = 'claude-opus-5-5' AND effective_from = '1970-01-01T00:00:00.000Z' AND cache_read_per_mtok_usd_micros = 400000;

-- Model answers kept for reuse: only ones that ended normally and passed validation.
-- Derived text. `sources_json` lists the sessions the input came from; null means unknown, so any
-- deletion removes the row. The same holds in the two tables below.
CREATE TABLE ai_cache (
  key TEXT PRIMARY KEY,              -- hash of model, instructions, data, schema and effort
  text TEXT NOT NULL,
  sources_json TEXT,
  created_at TEXT NOT NULL
);

-- Requests in the Message Batches API that have not been collected or consumed.
CREATE TABLE ai_batch_requests (
  key TEXT PRIMARY KEY,              -- the cache key, also the custom_id
  batch_id TEXT,                     -- null until the submission is confirmed
  api_key_hash TEXT NOT NULL,
  job_id TEXT NOT NULL,              -- the job that submitted it
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  reserved_usd_micros INTEGER NOT NULL,
  error_type TEXT,                   -- set when the request ended without a message
  text TEXT,                         -- set once collected, until a job has validated it
  stop_reason TEXT,
  refusal_category TEXT,
  discard INTEGER NOT NULL DEFAULT 0 CHECK (discard IN (0,1)),  -- account for it, do not keep the answer
  sources_json TEXT,
  created_at TEXT NOT NULL
);

-- A batch answer that failed validation, kept only for the job that paid for it, until that job ends.
CREATE TABLE ai_rejected (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  stop_reason TEXT,
  refusal_category TEXT,
  sources_json TEXT,
  PRIMARY KEY (job_id, key)
);
