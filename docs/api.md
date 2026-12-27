# HTTP API (other than ingestion)

The token-authenticated ingestion endpoint is in [openapi.yaml](openapi.yaml). Everything here is
used by the web app. Request schemas live in `src/shared/*.ts` and next to each route.

> **Re-check:** dashboard/insights routes and settings features were being added while this was
> written. Compare with `src/server/index.ts` and `src/server/auth.ts` before relying on this list.
> No dashboard or insights routes are documented here.

## Conventions

- JSON in and out; bodies are limited to 10 MB.
- Auth is the `cc_session` cookie (HttpOnly, SameSite=Lax, 14 days). Except `/healthz`,
  `/api/auth/state`, `/setup` and `/login`, every endpoint below requires it.
- Signed-in non-GET requests must send `x-csrf-token` (returned by setup, login and `state`).
- Errors: `{ "error": string, "details"?: ... }` with 400, 401, 403, 404, 409, 413, 422, 429 or 500.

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
| `POST /api/auth/setup` | `{email, password}` (10-200 chars); only while no user exists |
| `POST /api/auth/login` | `{email, password}`; 10 per 15 min per address (also setup, separately) |
| `POST /api/auth/logout` | |
| `POST /api/auth/password` | `{currentPassword, newPassword}`; signs out other sessions |
| `PUT /api/auth/timezone` | `{timezone}` (IANA name) |

## Sessions, tokens, import, jobs

| Endpoint | Notes |
|---|---|
| `GET /api/sessions` | query: `q, source, project, repo, tag, status, from, to, page, page_size` (max 100) |
| `GET /api/sessions/filters` | `{sources, projects, repos, tags}` |
| `GET /api/sessions/:id` | `{session, messages, revisions, items, rule_runs}` |
| `PUT /api/sessions/:id/tags` | `{tags}` |
| `DELETE /api/sessions/:id` | deletes the session; linked items stay without excerpts |
| `POST /api/sessions/bulk-tags` | `{ids (1-100), tags}`; adds tags |
| `POST /api/sessions/bulk-delete` | `{ids (1-100)}` |
| `GET /api/tokens` | never returns token values |
| `POST /api/tokens` | `{label, source:{slug, label?}}`; the token is in this response only |
| `DELETE /api/tokens/:id` | revokes |
| `POST /api/import` | one `session-export/v1` document; same results as ingestion, no source restriction |
| `GET /api/jobs` | up to 200 failed or dead jobs with attempt history |
| `POST /api/jobs/:id/retry` | 409 unless failed or dead |

## Rules

| Endpoint | Notes |
|---|---|
| `GET /api/rules` | `{rules (with lastRun), aiAvailable}` |
| `POST /api/rules` | `{name, scope?, enabled?, condition, actions}` (`ruleSchema`) |
| `GET /api/rules/:id` · `PUT` · `DELETE` | `PUT` takes a full rule and optional `version` |
| `PATCH /api/rules/:id/enabled` | `{enabled}` |
| `GET /api/rules/:id/versions` · `/runs` | runs: last 200 |
| `POST /api/rules/preview` | `{rule, sessionId}`; dry evaluation of an unsaved rule |
| `POST /api/rules/:id/preview` | `{sessionId}` |
| `POST /api/rules/:id/reprocess` | `{filter?, dryRun?}`; filter: `sessionIds, source, project, repo, tag, status, from, to` |

`aiAvailable` is currently always `false`.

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
| `GET /api/prompts/:id/executions` | empty until execution is built |
| `POST /api/prompts/compose` | `{components, variables?, declared?}`; preview only |
| `GET /api/prompts/export?ids=a,b` · `POST /api/prompts/import` | prompts with their snippets |

Editor actions, `POST /api/prompts/:id/edit/<action>`; all take `{version, start, end}` plus:
`lock` (`reason?`), `unlock`, `optional` (`name?`), `variable` (`name`), `extract-snippet`
(`title, kind`), `replace` (`text` or `instruction`), `improve` and `rewrite` (`instruction?`).
`improve`, `rewrite` and `replace` with `instruction` answer 409 until there is API key support.

| Endpoint | Notes |
|---|---|
| `GET /api/snippets?kind=&q=` · `POST` | `{kind, title, body, parameters?}` |
| `GET` · `PUT` · `DELETE /api/snippets/:id` | `GET` includes `usedBy` |
| `GET /api/snippets/:id/versions` · `POST /api/snippets/:id/rollback` | `{version}` |
| `GET` · `POST /api/component-groups`, `GET` · `PUT` · `DELETE .../:id` | `{title, components}` |
| `GET` · `POST /api/preprocessing/pipelines`, `GET` · `PUT` · `DELETE .../:id` | `{name, enabled?, isDefault?, steps}`; the default cannot be deleted |
| `POST /api/preprocessing/run` | `text` or `promptId`; also `version?, variables?, pipelineId?, projectRules?`; AI steps are skipped |

## Data

| Endpoint | Notes |
|---|---|
| `GET /api/data/export` | JSON of all data except password, token and session secrets and settings |
| `GET` · `POST /api/data/backups` | list, create |
| `GET /api/data/backups/:name` | download (a full database, including password hash) |
| `POST /api/data/delete-all` | `{confirm:"DELETE", password}`; deletes everything, including the account; the audit log and backup files remain |
| `GET /api/data/audit?action=&offset=` | 100 per page; `action` is a prefix |
