# HTTP API (other than ingestion)

The token-authenticated endpoints (`/api/v1/...`: ingestion, publishing, item writing) are in
[openapi.yaml](openapi.yaml). Everything here is used by the web app. Request schemas live in `src/shared/*.ts` and next to each route.

## Conventions

- JSON in and out; bodies are limited to 10 MB.
- Auth is the `cc_session` cookie (HttpOnly, SameSite=Lax, 14 days). Except `/healthz`,
  `/api/auth/state`, `/setup`, `/login` and the token routes (`/api/v1/...`, bearer token), every endpoint below requires it.
- Signed-in non-GET requests must send `x-csrf-token` (returned by setup, login and `state`).
- Errors: `{ "error": string, "details"?: ... }` with 400, 401, 403, 404, 409, 413, 415, 422, 429, 500 or 502 (Anthropic API unreachable or failing).

```sh
curl -c jar -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"at-least-10-chars"}' http://localhost:3000/api/auth/login
# -> {"csrfToken":"..."}
curl -b jar -H 'x-csrf-token: <csrfToken>' -H 'content-type: application/json' \
  -d '{"label":"laptop","source":{"slug":"claude-code-local"}}' http://localhost:3000/api/tokens
```

## Health and auth

| Endpoint | Notes |
|---|---|
| `GET /healthz` | `{ok:true}` |
| `GET /api/auth/state` | `{needsSetup, user, csrfToken}` |
| `POST /api/auth/setup` | `{email, password}` (10-200 chars); only while no user exists; 415 unless `content-type: application/json` |
| `POST /api/auth/login` | `{email, password}`; 10 per 15 min per address (also setup, separately); 415 unless `content-type: application/json` |
| `POST /api/auth/logout` | |
| `POST /api/auth/password` | `{currentPassword, newPassword}`; signs out other sessions; 10 per 15 min per address |
| `PUT /api/auth/timezone` | `{timezone}` (IANA name) |

"Per address" is the connecting address; with `TRUST_PROXY=1`, the last `X-Forwarded-For` entry.

## Sessions, tokens, import, jobs

| Endpoint | Notes |
|---|---|
| `GET /api/sessions` | query: `q, source, project, repo, workspace, tag, status, from, to, page, page_size` (max 100) |
| `GET /api/sessions/filters` | `{sources, projects, repos, workspaces, tags}` |
| `GET /api/sessions/:id` | `{session, published, messages, revisions, items, rule_runs}` |
| `PUT /api/sessions/:id/tags` | `{tags}`; tags added here survive new revisions from the source |
| `GET /api/sessions/:id/messages/:messageId/versions` | `{versions: [{revision, content}]}`, older texts of a message |
| `GET /api/sessions/ingest-events` | the latest 100 rejected or conflicting pushes |
| `DELETE /api/sessions/:id` | deletes the session, executions run on it and their sessions, and quotes of it in other executions; linked items stay without excerpts |
| `POST /api/sessions/bulk-tags` | `{ids (1-100), tags}`; adds tags |
| `POST /api/sessions/bulk-delete` | `{ids (1-100)}` |
| `GET /api/tokens` | never returns token values |
| `POST /api/tokens` | `{label, source:{slug, label?}, can_write_items?}`; the token is in this response only; `can_write_items` (default false) cannot be changed later |
| `GET` · `PUT /api/publish-fields` | `{version, fields}`; `PUT {fields: [{key, label, type: text\|list\|url\|number\|boolean, required?, description?}]}` replaces the list (max 40) |
| `DELETE /api/tokens/:id` | revokes |
| `POST /api/import` | one `session-export/v1` document; same results as ingestion, no source restriction |
| `GET /api/jobs` | up to 200 failed, dead or waiting-to-retry jobs with attempt history |
| `POST /api/jobs/:id/retry` | 409 unless failed or dead |

## Publishing and item writing with a token

`Authorization: Bearer <token>`; no cookie or CSRF token. All token routes share 120 requests per
minute per token.

| Endpoint | Notes |
|---|---|
| `GET /api/v1/publish/fields` | `{version, fields}`, also as `ETag` |
| `POST /api/v1/publish/sessions` | a `session-export/v1` document plus `fields_version` and `fields`; 409 if the version is missing or old, 422 with one `key: message` per bad field; nothing is stored on refusal |
| `GET /api/v1/collections` | collections with field and status definitions; needs item writing |
| `POST /api/v1/collections/:id/items` | `{title, data?, status?, session?}`; creates, or updates the item with the same dedupe key |
| `PATCH /api/v1/collections/:id/items/:itemId` | `{data?, status?, session?}` |

- A required list may be `[]` (none); leaving it out is an error. Unknown keys are refused.
- Only the latest publish of a session is kept. It is in the data export (`session_published`) and is
  removed with the session.
- Values and statuses set by hand win: they are reported in `kept_manual` and recorded in the item
  history. Token writes cannot clear a value or rename an item.
- `session` is the `external_id` of a session of the token's source. Deleting that session removes the
  link, but the item and the values written to it stay, as for items made by rules.

## Rules

| Endpoint | Notes |
|---|---|
| `GET /api/rules` | `{rules (with lastRun), aiAvailable}` |
| `POST /api/rules` | `{name, scope?, enabled?, condition, actions}` (`ruleSchema`) |
| `GET /api/rules/:id` · `PUT` · `DELETE` | `PUT` takes a full rule and optional `version` |
| `PATCH /api/rules/:id/enabled` | `{enabled}` |
| `GET /api/rules/:id/versions` · `/runs` | runs: last 200 |
| `GET /api/notifications?unread=true&limit=` · `POST /api/notifications/:id/read` | list and mark read |
| `POST /api/rules/preview` | `{rule, sessionId}`; dry evaluation of an unsaved rule; 422 if the model answer is unusable; 30 per minute, shared with the next row |
| `POST /api/rules/:id/preview` | `{sessionId}` |
| `POST /api/rules/:id/reprocess` | `{filter?, dryRun?}`; filter: `sessionIds, source, project, repo, tag, status, from, to` |

Regex conditions and extraction read up to 10 MB of text, with a time limit per pattern; a slow pattern on a very long
session can time out.

`aiAvailable` is `true` once an API key is saved.

A model step reads at most 400000 characters: longer input keeps its start and end around a
`[truncated N characters]` line. The run result then has `truncatedCharacters` (a postprocessing run
says it in `error`). An `aggregate` action takes whole sessions up to that size (of a session with more
than 40 messages, the first and last 20) and records only those; `omittedSessions` counts the rest.

## Collections and items

`:id` is a collection; schemas are in `src/shared/collections.ts`.

| Endpoint | Notes |
|---|---|
| `GET /api/collections` · `POST` | |
| `GET /api/collections/templates` | |
| `POST /api/collections/from-template` | `{template, slug?, name?}` |
| `GET` · `PATCH` · `DELETE /api/collections/:id` | |
| `PUT /api/collections/:id/fields` | `{fields}` |
| `PUT /api/collections/:id/statuses` | `{statuses}` |
| `GET` · `PUT /api/collections/:id/rules` | `PUT {ruleIds}` |
| `POST /api/collections/:id/reprocess` | `{filter?, dryRun?}` |
| `GET` · `POST /api/collections/:id/views`, `PUT` · `DELETE .../views/:viewId` | `{name, layout, config}` |
| `GET /api/collections/:id/items` | query: `q, status, reviewed, filters` (JSON array), `sort, dir, groupBy, limit` (max 500), `offset` |
| `POST /api/collections/:id/items` | `{title, data?, status?}` |
| `GET /api/collections/:id/items/:itemId` | `{item, revisions, sources}` |
| `PATCH .../items/:itemId` | `{version, title?, data?, status?, reviewed?}` |
| `DELETE .../items/:itemId` | |
| `POST .../items/:itemId/review` | `{version}` |
| `POST .../items/:itemId/merge` | `{loserId, version?}` |
| `GET /api/collections/:id/duplicates` | `{groups}` |
| `GET /api/collections/:id/export` | `format=json\|csv`, same filters as the item list |

## Prompt Studio

| Endpoint | Notes |
|---|---|
| `GET /api/prompts` | query: `q, category, tag, favourite, template` |
| `GET /api/prompts/facets` | |
| `POST /api/prompts` | `{title, category?, tags?, favourite?, isTemplate?, body?, components?, variables?, protectedSpans?, changeSummary?}` |
| `GET` · `PATCH` · `DELETE /api/prompts/:id` | `PATCH` changes details only |
| `GET` · `POST /api/prompts/:id/versions` | `POST` takes `baseVersion` and content |
| `GET /api/prompts/:id/versions/:version` | |
| `GET /api/prompts/:id/compare?from=&to=` | with diff |
| `POST /api/prompts/:id/rollback` | `{version, unlock?}` |
| `POST /api/prompts/:id/duplicate` | `{title?, isTemplate?}` |
| `POST /api/prompts/:id/assemble` | `{version?, variables?}`; 422 if assembly is blocked |
| `GET /api/prompts/:id/executions` | last 100 runs of the prompt |
| `POST /api/prompts/compose` | `{components, variables?, declared?}`; preview only |
| `GET /api/prompts/export?ids=a,b` · `POST /api/prompts/import` | prompts with their snippets |

Editor actions, `POST /api/prompts/:id/edit/<action>`; all take `{version, start, end}` plus:
`lock` (`reason?`), `unlock`, `optional` (`name?`), `variable` (`name`), `extract-snippet`
(`title, kind`), `replace` (`text` or `instruction`), `improve` and `rewrite` (`instruction?`).
`improve`, `rewrite` and `replace` with `instruction` answer 409 without a saved API key.

| Endpoint | Notes |
|---|---|
| `GET /api/snippets?kind=&q=` · `POST` | `{kind, title, body, parameters?}` |
| `GET` · `PUT` · `DELETE /api/snippets/:id` | `GET` includes `usedBy` |
| `GET /api/snippets/:id/versions` · `POST /api/snippets/:id/rollback` | `{version}` |
| `GET` · `POST /api/component-groups`, `GET` · `PUT` · `DELETE .../:id` | `{title, components}` |
| `GET` · `POST /api/preprocessing/pipelines`, `GET` · `PUT` · `DELETE .../:id` | `{name, enabled?, isDefault?, steps}`; the default cannot be deleted |
| `POST /api/preprocessing/run` | `text` or `promptId`; also `version?, variables?, pipelineId?, projectRules?`; AI steps are skipped without an API key |

Editor actions that ask the model and preprocessing runs allow 30 calls per minute each.

## Anthropic settings

| Endpoint | Notes |
|---|---|
| `GET /api/anthropic` | `{configured, maskedKey, keyError, defaultModel, backgroundModel, batchBackground, pendingBatchUsd, monthlyLimitUsd, tokenCap, spentThisMonthUsd, prices}`; a price may have `long` (rates for prompts over `long.overTokens`); the key is never returned |
| `PUT` · `DELETE /api/anthropic/key` | `{key}` |
| `PUT /api/anthropic/settings` | `{defaultModel?, backgroundModel?, batchBackground?, monthlyLimitUsd?, tokenCap?}`; `null` switches a limit off; unknown model is 422 |
| `PUT /api/anthropic/prices` | `{model, inputUsd, outputUsd, cacheReadUsd?, cacheWriteUsd?}` per million tokens; a new version from now |
| `GET /api/anthropic/models?refresh=1` | `{models, source: api or price_table, fetchedAt, error}`; cached 24 h |
| `POST /api/anthropic/test` | one small call: `{ok, model, costUsdMicros, error}`; 10 per minute |

Defaults: model `claude-opus-5-6`, 20 USD per calendar month (UTC), 200000 tokens per execution
(estimated input plus `max_tokens`; `max_tokens` is lowered to fit). Before every call the app
estimates the input at 4 characters per token; a blocked call answers 409 (no key) or 429.

Running cost:

- `defaultModel` runs executions. `backgroundModel` (default `claude-sonnet-5-6`) runs everything
  else: rule AI, summaries, queries, classification, pre- and postprocessing, editor actions.
- Execution follow-up turns use prompt caching; a first turn does not.
- A background answer is reused for 30 days when model, instructions, data, schema and effort are
  identical; only answers that ended normally and passed validation. A hit is a usage record with
  cost 0. Rule reprocess, a manual pipeline run, a job retry and editor actions ask again.
  Deleting a session (or a re-push that removes messages) removes the answers built from it and
  those of unknown origin (queries, preprocessing, editor); the data export includes the cache.
- `batchBackground` (default off) sends the AI calls of rule and postprocessing jobs through the
  Message Batches API at half price. Results can take up to 24 hours. Aggregate actions stay direct.
  Pending batches count against the spend limit at their worst case.

## Executions

`POST /api/executions` and `POST .../messages` answer with `text/event-stream`: `start {id}`,
`delta {text}`, `thinking {text}`, `error {message}`, `done {execution}`. Errors found before the
call are ordinary JSON errors. Closing the connection cancels the call. 30 runs or replies per
minute per user.

| Endpoint | Notes |
|---|---|
| `POST /api/executions` | `{promptId?, version?, text?, variables?, pipelineId?, system?, model?, maxTokens?, effort?, thinking?, temperature?, parentExecutionId?}`; `promptId` or `text`; `text` replaces the prompt's text; omitted `pipelineId` is the default preprocessing pipeline, `null` none |
| `GET /api/executions?status=&promptId=&limit=&offset=` | history; `originalInput` is cut to 200 characters, `processedInput` and `output` are left out |
| `GET /api/executions/:id` | `{execution, messages, transformLog, children}` |
| `POST /api/executions/:id/messages` | `{content}`; another turn; 409 while running |
| `POST /api/executions/:id/cancel` | `{cancelled}`; partial output is kept |
| `DELETE /api/executions/:id` | deletes the execution and its session |

Each finished turn is ingested as a session of source `command-center` (revision = turn number).

## Postprocessing

| Endpoint | Notes |
|---|---|
| `GET` · `POST /api/postprocessing/pipelines`, `GET` · `PUT` · `DELETE .../:id` | `{name, trigger: ingest\|execution_completed\|manual, enabled?, steps: [{kind, config}]}` |
| `POST /api/postprocessing/pipelines/:id/run` | `{sessionId}`; a new manual run, 202 |
| `GET /api/postprocessing/pipelines/:id/runs` | last 100 |

Step kinds: `evaluate {criteria}`, `extract {target: entities|decisions|questions, mode, entityKinds?, pattern?}`,
`update_collections {collection, mode, title?, values?}`, `structured_output {instructions, fields}`,
`follow_ups {mode}`, `detect_incomplete {mode, requirements?}`, `summarise {mode, instructions?}`,
`compare_outputs {instructions?}`, `trigger_prompt {promptId, when: always|incomplete}`,
`create_record {text?}`. `mode` is `deterministic` or `ai`.

A prompt run by a rule or a pipeline cannot run again in the same chain of automated runs, and a
chain stops at depth 3; refused runs are recorded as failed. Such prompts may use the variables
`{{conversation}}`, `{{last_response}}`, `{{session_title}}` (delimited as data) and `{{session_ref}}`.
Each delimited value holds at most 100000 characters: a longer one loses its middle, marked
`[truncated N characters]`.

## Dashboard and insights

| Endpoint | Notes |
|---|---|
| `GET /api/dashboard` | `{widgets}` with their data |
| `PUT` · `DELETE /api/dashboard/layout` | `PUT {widgets}` (max 40); `DELETE` restores the default |
| `GET /api/insights/entities` · `/entities/:id` | |
| `POST /api/insights/entities/:id/merge` | `{loserId}` |
| `GET /api/insights/trends?bucket=&of=` | `bucket`: `day, week, month` (default); `of`: `entities` (default), `topics` |
| `GET /api/insights/contradictions` · `/repeated` · `/unresolved` · `/records` · `/decisions` · `/gaps` | |
| `PATCH /api/insights/records/:id` | `{status: open\|resolved\|dismissed}` |
| `PATCH /api/insights/decisions/:id` | `{status: open\|decided\|reversed}` |
| `GET /api/insights/query?q=` | stored claims and sources; never calls the model |
| `POST /api/insights/query` | `{question}`; may call the model; 30 model calls per minute |

## Data

| Endpoint | Notes |
|---|---|
| `GET /api/data/export` | JSON of all data except password, token and session secrets, the API key hash and encrypted settings |
| `GET` · `POST /api/data/backups` | list, create |
| `POST /api/data/backups/:name` | `{password}`; download (a full database, including password hash) |
| `POST /api/data/delete-all` | `{confirm:"DELETE", password}`; deletes everything, including the account, backups and database copies; only the audit log remains |
| `GET /api/data/audit?action=&offset=` | 100 per page; `action` is a prefix |

Backup download and delete-all share 10 password tries per 15 min; a wrong one is audited.
