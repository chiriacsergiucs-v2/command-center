# AI Session Intelligence & Prompt Studio: product specification

Status: step-1 spec (goal `goals/ai-session-intelligence-spec.md`). No code exists yet. Source: master prompt (artifact https://claude.ai/artifact/1MiqWX8SUvpMLtTuKPZME6), sections 1-14, verbatim.

Ask map: A1 requirements (section 1), A2 gaps and edge cases (section 2), A3 architecture (section 3), A4 database schema (section 4), A5 UX (section 5), A6 coverage map (section 1.2), A7 decision ledger (section 6), A8 definition-of-done map (section 7).

---

## 1. Requirements (A1) and coverage map (A6)

### 1.1 Requirements by master-prompt section

Each requirement has an ID (R-section-n) so later goals can trace it.

**Section 2 — Technical constraints**
- R-2.1 TypeScript end to end (server, web, shared contracts, tests, tooling).
- R-2.2 Persistent database with versioned migrations and a backup/restore path.
- R-2.3 Secure authentication: password hashing, session cookies (HttpOnly, SameSite=Lax, Secure when HTTPS), CSRF protection on state-changing routes, login rate limiting.
- R-2.4 Responsive UI (mobile and desktop layouts, touch-usable targets).
- R-2.5 Independently deployable: single Docker image plus volume for data; no external service required.
- R-2.6 Anthropic integration using a user-supplied API key.
- R-2.7 Modular architecture: each domain module (ingestion, rules, collections, prompts, execution, jobs, insights, auth, audit) is a folder with a public interface.
- R-2.8 No mandatory paid services. Optional services (Anthropic API) are user-configured.

**Section 3 — Session ingestion**
- R-3.1 Authenticated HTTP ingestion API (`POST /api/v1/ingest/sessions`), documented in OpenAPI.
- R-3.2 Accepts active and archived sessions (`status` field).
- R-3.3 Complete snapshot and incremental update modes (`mode: full | patch`; patch carries new messages after a known revision).
- R-3.4 Session identifiers (`external_id`, unique per source) and monotonically increasing `revision`.
- R-3.5 Conversation messages (role, content, index, timestamp) and metadata (model, tokens if given, client version).
- R-3.6 Repository, project and workspace associations (`repo`, `project`, `workspace` fields, normalised into tables).
- R-3.7 Tags and timestamps (created_at, updated_at, started_at, ended_at).
- R-3.8 Idempotent ingestion: a request key (`Idempotency-Key` header or content hash) returns the stored result on replay; identical revision + content hash is a no-op.
- R-3.9 Duplicate detection: same source + external_id + different hash at same revision is a conflict, recorded, not silently overwritten.
- R-3.10 Manual import: UI upload of a JSON export in the same schema, through the same ingestion service.
- R-3.11 Search and filtering of sessions (FTS5 text plus filters: source, project, repo, tag, status, date range).
- R-3.12 Processing history and retry: every processing run is a job with attempts, errors and next retry time.
- R-3.13 No dependency on private Claude account conversations: the only input path is pushed data or manual import.

**Section 4 — Intelligence engine**
- R-4.1 Generic rule engine: a rule = scope + condition tree + ordered actions + enabled flag + version.
- R-4.2 Recursive condition builder: groups with AND / OR / NOT; leaves below.
- R-4.3 Leaf operators: contains, not contains, equals, not equals, starts with, ends with, regex, exists, not exists, numeric comparison (`<, <=, >, >=, =`), date comparison (before, after, within N days), semantic AI classification (prompt-defined label, evaluated by the LLM with structured output).
- R-4.4 Condition targets: user prompts, assistant responses, full conversation, session metadata, project, repository, tags, previously extracted data (item fields).
- R-4.5 Actions (each rule can run several): add item to collection; extract structured entities; update existing item; categorize; summarise; extract decisions and requirements; identify unanswered questions; aggregate across sessions; trigger another rule; execute a saved prompt; generate a notification.
- R-4.6 Deterministic and AI-powered processing, separately or combined. Deterministic-only rules never call the API.

**Section 5 — Dynamic collections**
- R-5.1 User-defined collections: name, slug, description, fields, statuses, extraction instructions, associated rules.
- R-5.2 Field types: text, long text, number, money (amount + currency), date, url, enum, boolean, multi-select, reference to another item, entity, list of records (with a sub-field schema).
- R-5.3 Extraction instructions per collection: natural-language guidance plus a JSON schema derived from the fields.
- R-5.4 Views: table, card, list; filters, sort, group-by per view; saved views.
- R-5.5 Custom statuses per collection, with transitions optional.
- R-5.6 Manual editing with optimistic concurrency (`version` column).
- R-5.7 Duplicate detection (normalised key per collection: configurable fields, plus fuzzy title match) and merge (keeps history; loser marked `merged_into`).
- R-5.8 Source-session references (item ↔ session/message links with role: origin, update, contradiction, research).
- R-5.9 Item history: append-only revisions with actor (user, rule run, prompt execution) and diff.
- R-5.10 Export: CSV and JSON per collection, respecting filters.
- R-5.11 Reprocessing: re-run a collection's rules over selected historical sessions; automatic runs are idempotent per (rule version, session revision); reprocess is an explicit new run that updates, not duplicates, items through dedupe keys.
- R-5.12 Wishlist Validator is a seeded collection template with fields: product name, category, brand, model, price, currency, retailer, product link (retailer, price, currency, link and date are also kept per finding in an `offers` list field), alternatives, advantages, disadvantages, purchase considerations, research date, original conversation reference, purchase status, plus a Romania relevance flag. It uses the same engine; no hardcoded feature code. Repeated research on the same product consolidates into one item with history of findings (R-5.9). It is created at first-run setup (editable and deletable) with its rules enabled: a semantic rule matching product research, shopping, comparisons or purchase recommendations relevant to Romania (RON prices, Romanian retailers or `.ro` links, Romanian-language shopping talk, or an explicit mention of Romania), then entity extraction and add-or-update item. Unclear relevance is added with the flag off and left unreviewed. The rule needs an API key; without one it is queued and shown as pending.

**Section 6 — Dashboard**
- R-6.1 Widget grid; widgets: collection summary, new/unreviewed items, recent activity, recently ingested sessions, processing failures, pending reviews, saved prompts, execution history, API usage, insights.
- R-6.2 Rearrange (drag), resize, configure contents; layout saved per user.
- R-6.3 Every widget item links to its underlying record.

**Section 7 — Prompt Studio**
- R-7.1 Library: saved prompts with categories, tags, favourites, full-text search, version history, duplicate, import/export (JSON), execution history, templates.
- R-7.2 Editor: select text → behaviour: keep unchanged, improve, rewrite, replace, make optional, convert to variable, extract as snippet.
- R-7.3 Protected spans: locked text is excluded from every AI edit; unlock is an explicit action and audited.
- R-7.4 Visual diff, version comparison, rollback (rollback creates a new version).
- R-7.5 Snippets: typed (objective, role/persona, instruction, constraint, quality gate, execution flow, loop/callback, output contract, validation rule, reporting requirement); search, insert, reorder, parameters.
- R-7.6 Composer: ordered components with drag-drop; variables; conditional sections (expression on variables); component groups; nested templates (cycle-checked); dependencies (component A requires B); live assembled preview.

**Section 8 — Preprocessing**
- R-8.1 Ordered pipeline of steps, each: inject context, apply snippet, resolve variables, retrieve previous sessions (FTS), retrieve collection data, enforce mandatory instructions, optimise structure, remove redundant instructions, validate completeness, apply project rules.
- R-8.2 UI shows original, processed, and per-step transformation history with diffs.
- R-8.3 Deterministic steps are the default; AI-assisted steps are opt-in per pipeline and respect protected spans.

**Section 9 — Execution**
- R-9.1 Anthropic Messages API calls with model picker (default `claude-opus-5-6`; user can select any model from the models list), parameters (max_tokens, temperature only where the model accepts it, effort, thinking mode), system prompt.
- R-9.2 Streaming to the browser (SSE); cancellation via AbortController on server; partial output persisted.
- R-9.3 Multi-turn conversation in one execution thread.
- R-9.4 Retries: transient errors (429, 5xx, network) with exponential backoff and jitter; non-retryable errors stop at once.
- R-9.5 Token and cost tracking per call (input, output, cache read/write tokens; cost from a versioned price table the user can edit).
- R-9.6 Execution history and persisted results; re-execution with modified inputs creates a new execution linked to the parent.
- R-9.7 Every execution is ingested as a session (same pipeline as R-3) so rules and collections apply.

**Section 10 — Postprocessing**
- R-10.1 Pipelines triggered on ingest or execution completion: evaluate, extract, update collections, structured outputs, follow-up actions, incomplete-requirement detection, summaries, output comparison, subsequent prompt triggers, knowledge records.
- R-10.2 Recursion guard: a pipeline run carries a depth counter and a lineage set of (rule, session revision); exceeding depth 3 or repeating a lineage entry stops the run and records a failure.
- R-10.3 Spend guard: each job checks the monthly spend limit and a per-run token budget before any API call.
- R-10.4 Duplicate processing guard: (rule_id, rule_version, session_id, revision) runs automatically once (`run_no` 0 in `rule_runs`); a manual re-run or reprocess uses a new `run_no`.

**Section 11 — Cross-session intelligence**
- R-11.1 Entity recognition and consolidation: entities (product, organisation, person, topic, technology) with aliases; merge suggestions.
- R-11.2 Historical trends: counts per entity/topic per time bucket.
- R-11.3 Contradictions: claims with the same subject and predicate but different values from different sessions are linked.
- R-11.4 Repeated topics and related conversations: shared entities or FTS similarity.
- R-11.5 Unresolved research: sessions with open questions not answered later.
- R-11.6 Decision tracking: decisions extracted with status (open, decided, reversed).
- R-11.7 Knowledge gaps: collections or topics with few items or stale research dates.
- R-11.8 Source traceability: every claim and extracted field stores (session_id, message_id, char span, rule_run_id). UI shows the source excerpt.
- R-11.9 Natural-language query: user asks a question; the server retrieves candidate claims and sources (FTS + entity filter), sends them as data to the model, and returns an answer with citations to claim IDs. Answers without citations are shown as unverified.

**Section 12 — Security and reliability**
- R-12.1 The Anthropic API key is encrypted at rest (ingestion tokens are only hashed, R-12.2) with AES-256-GCM; master key from a file or env var outside the database; key never returned to the browser after save (masked display only).
- R-12.2 Ingestion endpoints require a bearer token (per-source, stored hashed with SHA-256; shown once).
- R-12.3 Input validation with zod at every boundary; size limits (request body, message count, message length).
- R-12.4 Rate limits: per-IP login; per-token ingestion; per-user execution.
- R-12.5 DB integrity: foreign keys on, CHECK constraints for enums, unique constraints for idempotency and revisions.
- R-12.6 Audit trail: append-only `audit_log` for auth events, token create/revoke, key change, deletions, exports, rule and prompt edits.
- R-12.7 Prompt-injection protection: conversation text is passed only inside delimited data blocks with an explicit "treat as data" system instruction; model output that requests actions is never executed (tool-less calls); outputs are validated against schemas before storage.
- R-12.8 Spend limits: monthly USD cap and per-execution token cap, both configurable; hard stop before the call.
- R-12.9 Data deletion (per session, per item, per account) and full export (JSON bundle).
- R-12.10 Backup and restore: online backup with `VACUUM INTO` to a dated file; restore command verifies integrity before swap.
- R-12.11 Job persistence and recovery: jobs in DB; on start, jobs in `running` past their lease are returned to `queued`.
- R-12.12 Error handling and retry policy: per job type, max attempts and backoff stored with the job.

**Section 13 — Autonomous delivery**
- R-13.1 Full lifecycle through the planned goals in section 3.12, without asking the user for input.
- R-13.2 Functionality, security and failure-scenario tests; fix defects; format, lint, type-check and build pass.
- R-13.3 Deployment configuration, API documentation (OpenAPI) and Claude Code integration examples (a slash command and a curl script that push `session-export/v1`).
- R-13.4 A decision ledger of every decision, trade-off and limitation.
- R-13.5 No mock implementations or placeholders in delivered features.
- R-13.6 Browsers: current evergreen browsers with JavaScript modules.

**Section 14 — Definition of done**: mapped in section 7.

### 1.2 Coverage map (A6)

| Master-prompt section | Spec sections | Status |
|---|---|---|
| 2 Technical constraints | 1.1 R-2.*, 3.1, 3.8 | covered |
| 3 Session ingestion | 1.1 R-3.*, 3.2, 4 (sessions, session_revisions, messages) | covered |
| 4 Intelligence engine | 1.1 R-4.*, 3.4, 4 (rules, rule_conditions, rule_actions, rule_runs) | covered |
| 5 Dynamic collections | 1.1 R-5.*, 4 (collections, fields, items, item_revisions), 5.4 | covered |
| 6 Dashboard | 1.1 R-6.*, 5.2 | covered |
| 7 Prompt Studio | 1.1 R-7.*, 4 (prompts, prompt_versions, snippets), 5.5 | covered |
| 8 Preprocessing | 1.1 R-8.*, 3.5, 4 (pipelines, pipeline_steps) | covered |
| 9 Execution | 1.1 R-9.*, 3.6, 4 (executions, execution_messages, api_usage) | covered |
| 10 Postprocessing | 1.1 R-10.*, 3.8 (lineage), 4 (rule_runs) | covered |
| 11 Cross-session | 1.1 R-11.*, 4 (entities, claims, claim_sources, decisions) | covered |
| 12 Security and reliability | 1.1 R-12.*, 3.7, 3.8, 4 (audit_log, jobs, api_tokens, settings) | covered |
| 13 Autonomous delivery | R-13.*, section 3.12, section 6 | covered (process) |
| 14 Definition of done | section 7 | covered |

Per bullet, in master-prompt order:

| Section | Bullet → requirement |
|---|---|
| 2 | TypeScript 2.1; database 2.2; auth 2.3; responsive 2.4; deployable 2.5; Anthropic 2.6; modular 2.7; no paid services 2.8 |
| 3 | secure API 3.1; active/archived 3.2; full/incremental 3.3; ids/revisions 3.4; messages 3.5; associations 3.6; tags/time 3.7; idempotent 3.8-3.9; manual import 3.10; search 3.11; history/retry 3.12; no private access 3.13 |
| 4 | engine 4.1; nesting 4.2; operators 4.3; targets 4.4; all eleven actions 4.5; deterministic/AI 4.6 |
| 5 | fields 5.2; instructions 5.3; rules 5.1 + collection_rules; views 5.4; statuses 5.5; editing 5.6; dedupe/merge 5.7; sources 5.8; history 5.9; export 5.10; reprocess 5.11; wishlist 5.12 |
| 6 | all ten widgets 6.1; rearrange/configure 6.2; navigation 6.3 |
| 7 | library 7.1; editor behaviours 7.2; protection 7.3; diff/rollback 7.4; snippets 7.5; composer 7.6 |
| 8 | ten operations 8.1; history view 8.2; (design) 8.3 |
| 9 | model/params 9.1; streaming/cancel 9.2; multi-turn 9.3; retries 9.4; cost 9.5; history/re-run 9.6; pipeline eligibility 9.7 |
| 10 | ten operations 10.1; safeguards 10.2-10.4 |
| 11 | entities 11.1; trends 11.2; contradictions 11.3; topics/related 11.4; unresolved 11.5; decisions 11.6; gaps 11.7; traceability 11.8; NL query 11.9 |
| 12 | keys 12.1; ingest auth 12.2; validation 12.3; rate limits 12.4; integrity 12.5; audit 12.6; injection 12.7; spend 12.8; delete/export 12.9; backup 12.10; jobs 12.11; retry 12.12 |
| 14 | section 7 |

Open items: none in coverage. Open technical questions are listed in section 8.

---

## 2. Missing capabilities and edge cases (A2)

| # | Gap or edge case | Decision |
|---|---|---|
| E1 | Claude Code exporter format is not defined by the master prompt | Define a versioned JSON schema `session-export/v1` (section 3.2). Exporter itself is out of scope for step 1. |
| E2 | Same session pushed twice with different content at same revision | Conflict record, not overwrite (R-3.9). |
| E3 | Patch arrives before base revision | Reject with 409 and `expected_revision`; client resends full snapshot. |
| E4 | Session archived then reactivated | Status is a field; reactivation creates a new revision. |
| E5 | Very large sessions (thousands of messages) | Max 2,000 messages per request and 200 KB per message; longer sessions are sent as several patches. |
| E6 | Regex catastrophic backtracking | Regex evaluated with a linear-time engine (RE2 via `re2` package) or with timeout and max input length; decision: use `re2` bindings if they install on Docker `node:22-slim`, else a per-match time budget of 50 ms. Open question O1. |
| E7 | Semantic classification cost | Cached per (rule version, session revision, label set); counted against spend limit. |
| E8 | Rule loops (rule A triggers B triggers A) | Recursion guard (R-10.2). |
| E9 | Model returns invalid JSON or violates schema | Structured outputs are primary; on schema failure, one retry with the validation error, then job failure. |
| E10 | Model refusal (`stop_reason: refusal`) | Recorded as an execution with status `refused` and its category; not retried automatically. |
| E11 | Model deprecation or unknown model id | Model list fetched from Models API and cached 24 h; unknown ids rejected at save. |
| E12 | Key rotated while jobs run | Each job reads the key at start; running jobs finish with the old key. |
| E13 | Two users on one instance | Single-owner by default (one admin account created at setup); multi-user is a non-goal for v1 and is listed in section 8. |
| E14 | Clock and timezone for date fields | All timestamps stored in UTC ISO-8601; display in the user's timezone setting. |
| E15 | Currency conversion for Wishlist prices | No conversion; store amount and currency as given; comparison within currency only. Romania default currency RON. |
| E16 | Duplicate product across retailers | Duplicate key = normalised brand + model; retailer kept as an offer list on the item. |
| E17 | Concurrent edits of an item | Optimistic concurrency via `version` (R-5.6); conflict returns 409 with current state. |
| E18 | Prompt edit that removes a protected span | Rejected at validation; unlock required (R-7.3). |
| E19 | Composer conditional on undefined variable | Evaluates to false and emits a validation warning. |
| E20 | Snippet parameter missing at assembly | Assembly blocked with the list of missing parameters. |
| E21 | Template cycle (A includes B includes A) | Detected at save; rejected. |
| E22 | Backup while writing | `VACUUM INTO` (consistent snapshot). |
| E23 | Restore to a newer schema version | Refused; restore only to same or older migration level, then migrate forward. |
| E24 | Disk full during ingestion | Transaction rolls back; job marked failed; dashboard shows failure. |
| E25 | Job lease expires while worker is alive (slow model call) | Lease renewed by heartbeat every 30 s; recovery only after lease + grace. |
| E26 | Deleting a session that items reference | Items keep their claims with `source_deleted: true`; the source excerpt is removed. |
| E27 | Export of deleted data | Deleted data is not in exports; audit entry records deletion. |
| E28 | Prompt injection inside a session message telling the system to change rules | Messages are data; no tool access; rule edits only via authenticated UI/API (R-12.7). |
| E29 | Ingestion token leaked | Token revoke immediately effective; audit entry. |
| E30 | Offline or self-hosted without internet | Ingestion, search, collections, prompts work offline; execution shows a clear "API unreachable" state. |
| E31 | Browser without JavaScript modules | Not supported (R-13.6). |
| E32 | Mobile editing of long prompts | Editor is usable at 360 px width; diff view stacks vertically. |

---

## 3. Architecture (A3)

### 3.1 Stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript (strict) everywhere | master prompt section 2 |
| Runtime | Node.js 22 LTS | built-in `node:sqlite` not relied on; `better-sqlite3` used |
| HTTP server | Hono + `@hono/node-server` | small, typed, works with zod validators |
| Database | SQLite (WAL mode) via `better-sqlite3` | no paid service, single file backup |
| ORM and migrations | Drizzle ORM + drizzle-kit SQL migrations | versioned SQL files in repo |
| Search | SQLite FTS5 (one regular FTS table kept in sync by the app) | probe-verified in this environment |
| Validation and shared types | zod in `packages/contracts` | one schema for API, UI, jobs |
| Web | Vite + React + TypeScript, TanStack Query, React Router | responsive SPA served by the server in production |
| Drag and drop | dnd-kit | accessible keyboard DnD |
| Diff | `diff` (jsdiff) | visual diffs |
| Charts (dashboard) | a small SVG chart set, no paid library | |
| AI | `@anthropic-ai/sdk` (current major) | master prompt section 2 |
| Tests (later goal) | Vitest (unit, integration), Playwright (end to end), mock Anthropic server | run against local fake API |
| Packaging | pnpm workspace; Docker multi-stage image on `node:22-slim` | self-host |

### 3.2 Repository layout (planned)

```
apps/server        Hono API, job worker entry, static web serving
apps/web           Vite React SPA
packages/contracts zod schemas, API types, export schema session-export/v1
packages/core      domain modules (ingestion, rules, collections, prompts, execution, jobs, insights, auth, audit)
packages/db        Drizzle schema, migrations, backup/restore CLI
docs/spec          this specification
deploy/            Dockerfile, compose file, env sample
```

Each domain module in `packages/core/src/<module>` exports only `index.ts`. Cross-module calls go through those exports. Enforced later by an import-boundary lint rule.

### 3.3 Session export schema `session-export/v1` (E1)

```
{
  "schema": "session-export/v1",
  "source": { "id": "claude-code-local", "label": "string" },
  "session": {
    "external_id": "string (1-200)",
    "revision": "integer >= 1",
    "status": "active | archived",
    "title": "string | null",
    "started_at": "ISO-8601 UTC",
    "ended_at": "ISO-8601 UTC | null",
    "project": "string | null",
    "repo": "string | null",
    "workspace": "string | null",
    "tags": ["string"],
    "metadata": { "model": "string | null", "client_version": "string | null" }
  },
  "messages": [
    { "index": 0, "role": "user | assistant | system | tool", "content": "string",
      "created_at": "ISO-8601 UTC | null", "model": "string | null" }
  ],
  "mode": "full | patch",
  "base_revision": "integer | null (patch only)",
  "content_hash": "sha256 hex of canonical JSON of session+messages"
}
```

The token's source is authoritative; a different `source.id` in the payload is rejected. A revision lower than the current one returns 409. The server computes the content hash of the stored session itself; a client hash is only checked against the request body.

Limits: 2,000 messages per request, 200 KB per message content, 10 MB per request body.

### 3.4 Ingestion flow

1. `POST /api/v1/ingest/sessions` with `Authorization: Bearer <token>` and optional `Idempotency-Key`.
2. Auth: token hash lookup → source id. Rate limit per token.
3. zod validation (size, enums, dates, index continuity).
4. In one transaction: upsert `sources`, `sessions`, `session_revisions`, `messages`, tags, project/repo/workspace links; insert `ingest_events`.
5. Replies: `201` new revision, `200` no-op (same hash), `409` conflict (E2) or missing base (E3).
6. Commits, then enqueues `process_session` jobs for enabled rules (R-10.4 unique key prevents duplicates).

### 3.5 Rule engine

- A rule is stored as a JSON condition tree (validated by zod discriminated union) and an ordered action list.
- Evaluation: pure function `evaluate(tree, context)` with context built once per session revision: prompts, responses, conversation text, metadata, tags, previous extractions.
- Deterministic leaves run in process. Semantic leaves and AI actions create `model_call` sub-jobs, cached by (rule_version, session_revision, leaf id).
- Actions write through the collections module (never directly to tables), so history and validation apply.

### 3.6 Execution flow

1. Compose prompt (Prompt Studio composer output) → preprocessing pipeline → final message list.
2. Spend check (R-12.8) and token budget check.
3. Create `executions` row (status `running`); call Messages API with streaming; forward deltas to browser via SSE; persist partial text every 2 s.
4. On completion: store usage and cost; write `execution_messages`; ingest the execution as a session (R-9.7).
5. Cancel: browser calls cancel; server aborts the request; status `cancelled`; partial output kept.

### 3.7 Security model

- Session auth: Argon2id password hash (`argon2` package); session row with random 256-bit token stored hashed; cookie `HttpOnly; SameSite=Lax; Secure` on HTTPS.
- CSRF: double-submit token on non-GET routes; ingestion uses bearer tokens (no CSRF needed).
- Secrets: master key from `APP_MASTER_KEY_FILE` (or env); AES-256-GCM envelope for the Anthropic key. Rotation procedure documented; key never logged.
- Headers: strict CSP, `X-Content-Type-Options`, `Referrer-Policy: same-origin`.
- Logging: structured JSON; secrets and message bodies are redacted (messages logged by id only).

### 3.8 Job system

- `jobs` table: type, payload JSON, status (`queued | running | succeeded | failed | cancelled | dead`), attempts, max_attempts, run_after, lease_until, last_error, parent_job_id, lineage JSON, depth.
- Worker: in-process loop, polls every 500 ms; claims with `UPDATE ... WHERE status='queued' AND run_after<=now RETURNING`; heartbeat renews lease (E25).
- Retry policy per job type: model calls 5 attempts, exponential backoff 2 s → 60 s with jitter; deterministic jobs 3 attempts.
- Dead-letter: `dead` status after max attempts; visible on dashboard (processing failures widget).

### 3.9 Collections engine

Collection definition (fields, statuses, instructions) → generated JSON schema → extraction call → validation → dedupe key lookup → create item or append a revision and offers → `item_sources` rows per field → search index. Manual edits, merges and reprocessing go through the same module.

### 3.10 Prompt Studio

`prompts` module owns versions, protected spans, snippets, composition and assembly. Assembly is a pure function (composition + variables → text) used by the live preview and by execution. AI edit actions send only unprotected ranges as editable; the server rejects a proposal that changes a protected range.

### 3.11 Deployment

One container runs the API, static web app and job worker. A volume holds the database and backups; the master key is a mounted secret file. TLS terminates at a user-chosen reverse proxy. Health endpoint `/healthz`; migrations run at start.

### 3.12 Delivery plan (section 13, steps 6-13)

Planned follow-up goals, in order, each its own goal file:
1. Foundation: monorepo, contracts, DB migrations, auth, audit, settings and encrypted key store, CI-equivalent scripts.
2. Ingestion API, manual import, search, sessions UI.
3. Rule engine, collections engine, Wishlist template, reprocessing.
4. Prompt Studio (library, editor with protected spans, diff, snippets, composer), preprocessing.
5. Execution (streaming, cancel, retries, cost), postprocessing pipelines, guards.
6. Dashboard, cross-session intelligence, natural-language query.
7. Security review, backup/restore, Docker, docs, API examples, end-to-end suite, verification.

Tests start in goal 1 (the user's instruction for this goal: no tests before step 1 is done).

---

## 4. Database schema (A4)

Conventions: `id TEXT PRIMARY KEY` (ULID), `created_at`/`updated_at` TEXT ISO-8601 UTC, `PRAGMA foreign_keys = ON`, WAL mode. Enum columns use CHECK constraints. Soft delete only where stated; deletion is hard and audited.

```sql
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
```

Indexes not listed above are added with each module. Data removal (R-12.9) deletes rows with cascades and removes matching `search_fts` rows in the same transaction; export (R-12.9) writes one JSON bundle per user.

### 4.1 Migrations and backup

- Migrations: numbered SQL files `packages/db/migrations/0001_init.sql`, … generated by drizzle-kit and reviewed by hand. Each applied migration is recorded in `__migrations` with checksum. A startup check refuses to run if a recorded checksum differs.
- Backup: scheduled `backup` job runs `VACUUM INTO` (consistent copy) to `data/backups/app-YYYYMMDD-HHMMSS.db`; keeps the last 14 by default.
- Restore: CLI `restore <file>` verifies `PRAGMA integrity_check`, refuses newer migration levels (E23), stops the server, swaps the file, restarts.

---

## 5. UX (A5)

### 5.1 Global layout

- Desktop (≥ 1024 px): left navigation rail (Dashboard, Sessions, Collections, Rules, Prompts, Snippets, Execution, Insights, Settings); top bar with search (FTS across all kinds) and job indicator; main content area.
- Tablet (640–1023 px): collapsible rail.
- Mobile (< 640 px): bottom tab bar with 5 items (Dashboard, Sessions, Collections, Prompts, More); "More" sheet holds the rest. Tables switch to card lists; the rule builder becomes a single-column nested list.
- Keyboard: `/` focuses search, `g d`, `g s` … navigation shortcuts listed in a help dialog (`?`).

### 5.2 Dashboard (R-6)

- Grid of widgets (12 columns on desktop, 2 on mobile). Edit mode toggles drag handles and a "Add widget" picker.
- Widgets: Collection summary (counts per collection, click opens collection), New and unreviewed (list with Mark reviewed), Recent activity (audit-derived feed), Recently ingested sessions, Processing failures (dead and failed jobs with Retry), Pending reviews, Saved prompts (favourites), Execution history (last 10), API usage (month-to-date spend vs cap bar), Actionable insights (contradictions, unresolved questions, stale research).
- Each widget has a settings menu (rows, filter, collection choice) and a "Open full view" link.

### 5.3 Sessions

- List with search box, filter chips (source, project, repo, tag, status, date), and bulk actions (tag, delete).
- Session detail: header with metadata; conversation view (role-coloured bubbles, collapsible long messages); side panel with extracted items, rule runs, revision history; "Re-run rules" action.
- Manual import: drop a JSON file; preview of detected sessions; confirm.

### 5.4 Collections

- Collection page: view switcher (Table, Cards, List), toolbar (filters, sort, group-by, saved views), status tabs.
- Table: sticky header, inline edit on double-click or Enter, column resize, keyboard navigation.
- Item drawer (side sheet on desktop, full screen on mobile): all fields, status, sources with excerpts (link to session message), history timeline with diffs, duplicates with Merge action.
- Collection settings: fields (add, reorder, type, options), statuses (add, reorder, terminal), extraction instructions (text area with preview of the generated schema), associated rules, dedupe fields, Export, Reprocess (choose sessions by filter, shows count and estimated model calls before confirm).
- Wishlist Validator appears in the collection list from first-run setup; "Create from template" makes further copies (fields, statuses, instructions and rules).

### 5.5 Rules (rule builder)

- Rule list with name, scope, enabled toggle, version, last run status.
- Editor: left = condition tree, right = actions and a preview panel.
- Tree: group nodes show AND / OR / NOT with add-leaf and add-group buttons; drag to reorder; nesting limited to 8 levels with a visible depth indicator.
- Leaf row: target selector (prompt, response, conversation, metadata, project, repository, tags, extracted field), operator selector (operators appropriate to the target type), value input (text, regex with live test, number, date picker, label list for semantic classification).
- Actions list: ordered; each action has its own form; "AI" badge on model-using actions; cost estimate shown.
- Preview: run the rule against one chosen session without saving; shows matched leaves, the evaluation trace, and the actions that would run.

### 5.6 Prompt Studio

- Library: grid or list, category and tag filters, favourites star, search, "New from template", duplicate, import/export.
- Editor: two panes on desktop (editor and preview), tabbed on mobile.
  - Text selection shows a floating toolbar: Keep unchanged (locks span), Improve, Rewrite, Replace, Make optional (wraps in an optional marker), Convert to variable (named input), Extract as snippet (creates snippet and replaces with reference).
  - Protected spans are shown with a lock icon and a muted background; AI actions never touch them; Unlock requires confirmation and is audited.
  - Each AI action shows a proposal diff; Accept or Reject per hunk.
- Versions panel: list with timestamps and change summary; compare two versions (side-by-side diff); rollback creates a new version.
- Snippets: library with kind filter, search, parameter form; drag into composer.
- Composer: vertical list of components with drag handles (dnd-kit keyboard-accessible), add component menu, variable panel, conditional expression editor with a "as seen" preview of the branch taken, group and nested template insertion, dependency markers, live assembled preview with variable values entered at the top.
- Preprocessing view (R-8.2): three columns on desktop (Original, Processed, Steps), stacked on mobile; each step expandable with its diff.

### 5.7 Execution

- Run panel: prompt picker, model select (from Models API list), parameters (max tokens, effort, thinking display), spend indicator, Run and Cancel buttons.
- Output streams into a message view with a Stop button; partial output retained on cancel.
- History list with filters; detail shows original vs processed input, usage and cost, refusal category if any, and "Re-run with edits" (creates child execution).

### 5.8 Insights

- Tabs: Entities, Trends, Contradictions, Repeated topics, Unresolved research, Decisions, Knowledge gaps.
- Natural-language query box at top: answer text with citation chips; clicking a chip opens the claim and its sources; unverified answers show a warning badge.

### 5.9 Settings

- Anthropic: key entry (write-only, masked after save), test connection button (one minimal call, shows cost), default model, spend limits (monthly USD, per-execution tokens).
- Ingestion tokens: list, create (shown once), revoke; last-used time.
- Data: export bundle, delete account data (typed confirmation), backup list and manual backup button.
- Audit log viewer with filters.
- Account: password change, timezone.

### 5.10 First run, login and pipelines

- First run: create the owner account, optionally add the Anthropic key, seed the Wishlist collection, show the first ingestion token. Login screen afterwards.
- Pipeline editor (Settings → Pipelines): pre and post tabs; add, reorder and configure steps; choose the trigger for post pipelines; enable or disable; run history.
- Run panel also has system prompt, temperature (where the model accepts it) and thinking mode, and a reply box under the output for further turns.

### 5.10a Empty, error and loading states

- Every list has an empty state with a single next action (for example "Send your first session" with the ingestion curl example).
- Errors: inline with retry; API quota errors show current spend and cap.
- Loading: skeleton rows, not spinners, for lists over 300 ms.

### 5.11 Accessibility

- WCAG 2.1 AA target: contrast 4.5:1, focus rings, labelled controls, keyboard operation for all DnD (keyboard reorder with arrow keys), live region for streaming output and job completions.

---

## 6. Decision ledger (A7)

Each entry: Ruling — why — cost if wrong.

- Ruling: stack is Node 22, TypeScript, Hono, Vite+React, zod, pnpm workspace — chosen to keep one language and no paid services — cost if wrong: rewrite of apps and contracts, est. one goal.
- Ruling: SQLite with `better-sqlite3` and Drizzle migrations — single-file backup, zero ops, enough for single-owner load — cost if wrong: migration to Postgres later; schema is portable SQL except FTS5 and triggers.
- Ruling: FTS5 for search — built into SQLite, probe verified in this environment (SQLite 3.54.1) — cost if wrong: swap for another index behind `search` module.
- Ruling: in-process job worker with DB-persisted jobs — no broker service needed — cost if wrong: horizontal scaling needs an external queue (out of scope for v1).
- Ruling: collections are the single extraction store; Wishlist Validator is a seeded template — master prompt section 5 states it is not a separate feature — cost if wrong: duplicated code paths.
- Ruling: Anthropic key encrypted with AES-256-GCM, master key outside DB — protects key in a stolen DB file — cost if wrong: losing master key makes stored key unrecoverable (user re-enters it).
- Ruling: default model `claude-opus-5-6`; model list from API — master prompt default; user may change — cost if wrong: higher spend per call; spend caps protect.
- Ruling: structured outputs for extraction; schema failures retried once — reduces parse errors — cost if wrong: extra call on failure.
- Ruling: single-owner account in v1 — master prompt does not ask for multi-user — cost if wrong: schema and permission work later (most tables have no `user_id`; a migration would add it).
- Ruling: regex via RE2 if it installs, else time-budgeted engine — prevents ReDoS on user-supplied patterns — cost if wrong: some PCRE-only syntax unsupported; documented.
- Ruling: tests against a local fake Anthropic API — no key in this environment; deterministic — cost if wrong: a live smoke test needs a user key (optional manual step).
- Ruling: no mock implementations in the shipped app; fake API is test-only — master prompt section 13 forbids placeholders in delivered features — cost if wrong: none for shipped code.
- Ruling: spend caps and recursion guards are on by default — master prompt section 10 — cost if wrong: some legitimate pipelines hit caps; raise in settings.
- Ruling: no PR can exist until a first branch is pushed to the empty repo — repo has no commits — cost if wrong: the first push becomes the base branch.
- Ruling: maker picks general-purpose for the single spec task — repo has no project agents — cost if wrong: none for one task.
- Ruling: no first-prompt picker and no brainstorming skill — master prompt forbids requesting input — cost if wrong: none.
- Ruling: cost of Anthropic calls shown in USD from a user-editable price table — prices change; table is versioned — cost if wrong: displayed cost differs from the bill; billing is authoritative.

- Ruling: request limits 2,000 messages, 200 KB per message, 10 MB body — bounded memory — cost if wrong: clients must send more patches.
- Ruling: pipeline and rule depth limit 3 — stops loops and runaway spend — cost if wrong: deeper chains are cut; raise the constant.
- Ruling: duplicate key for products is brand plus model; no currency conversion — avoids wrong merges and invented rates — cost if wrong: manual merges; no cross-currency compare.
- Ruling: keep the last 14 backups — bounded disk — cost if wrong: older restore points lost.
- Ruling: Wishlist is seeded and enabled at first run — the master prompt says identify automatically — cost if wrong: unwanted model calls; disable the rules.

Limitations recorded:
- L1: no code in this step; all behaviour is specified, not verified.
- L2: Claude Code exporter is not implemented here; the export schema is the contract.
- L3: no live API verification (no key available).

---

## 7. Definition-of-done map (A8)

| Master-prompt section 14 item | Delivered by spec section |
|---|---|
| Receive sessions through the ingestion API | 3.3, 3.4, R-3.1 to R-3.10 |
| Create custom collections and extraction rules | 4 (collections, rules), 5.4, 5.5, R-5.1, R-4.1 |
| Automatically process incoming conversations | 3.4 step 6, 3.5, 3.8 |
| Review, edit and aggregate extracted information | 5.4, R-5.6, R-5.9, R-11.1 |
| Store, compose and modify prompts | 4 (prompts, versions, snippets, composition), 5.6, R-7.1, R-7.6 |
| Protect selected prompt content | R-7.3, E18, 5.6 |
| Execute prompts using their Anthropic API key | 3.6, R-9.1 to R-9.7, R-12.1 |
| Apply preprocessing and postprocessing pipelines | R-8.1 to R-8.3, R-10.1 to R-10.4, 4 (pipelines, pipeline_steps, pipeline_runs) |
| Retrieve historical data | R-3.11, R-11.9, 5.3 |
| Deploy the application independently | 3.1 packaging, 4.1 backup, R-2.5 |

Verification of these items happens in later goals (section 3.12). This step verifies only that the spec covers them.

---

## 8. Open questions

- O1: `re2` native binding on `node:22-slim` — to test in goal 1. Fallback defined in E6.
- O2: exact Claude Code exporter that produces `session-export/v1` — the user's export tool is not in this repo; the schema is the contract.
- O3: default timezone is Europe/Bucharest in the seed; confirm or change.
- O4: whether the user wants multi-user in a later release (v1 is single-owner).
- O5: which Anthropic model list default is shown first in the picker (defaults to claude-opus-5-6 per ruling).
