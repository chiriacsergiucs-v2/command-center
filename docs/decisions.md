# Decisions

Collected from the specification (section 6) and the goal files in `goals/`. Each entry: ruling, why,
cost if wrong. Many specification rulings cover features that are not built yet. Where a later ruling
replaces an earlier one, the earlier one is marked.

## Current build rulings (goals/ai-session-intelligence-build.md)

| Ruling | Why | Cost if wrong |
|---|---|---|
| API key storage, key entry and every live Anthropic call path come last, just before the tests | user's instruction: "defer api key and tests till the last step" | reorder that step |
| All tests are written in the last step; earlier steps are checked by typecheck and build | same instruction | defects found late |
| Plain numbered SQL migrations over `better-sqlite3`, no Drizzle | the specification already holds the schema as SQL; a second TypeScript copy would drift | add a Drizzle schema later |
| One package (`src/shared`, `src/server`, `src/web`) instead of the planned apps/packages layout | less configuration, same module boundaries | move folders |
| Stay on the working branch; no pull request (no base branch) | the remote had no base branch | history split later |

## Specification ledger (section 6)

| Ruling | Why | Cost if wrong |
|---|---|---|
| Node 22, TypeScript, Hono, Vite + React, zod, pnpm workspace (*workspace layout replaced above*) | one language, no paid services | rewrite of apps and contracts |
| SQLite with `better-sqlite3` and Drizzle migrations (*Drizzle replaced above*) | single-file backup, no operations, enough for one owner | move to Postgres; FTS5 and triggers are not portable |
| FTS5 for search | built into SQLite | swap the index behind the `search` module |
| In-process job worker with jobs persisted in the database | no broker needed | horizontal scaling needs an external queue |
| Collections are the single extraction store; Wishlist Validator is a seeded template | the brief says it is not a separate feature | duplicated code paths |
| Anthropic key encrypted with AES-256-GCM, master key outside the database | protects the key in a stolen database file | losing the master key means re-entering the key |
| Default model `claude-opus-5-6`, model list from the API | brief's default; user may change | higher spend per call |
| Structured outputs for extraction, schema failures retried once | fewer parse errors | one extra call on failure |
| Single owner account in v1 | multi-user was not asked for | schema and permission work later |
| Regex via RE2 if it installs, else a time-budgeted engine | prevents ReDoS from user patterns | some PCRE syntax unsupported |
| Tests run against a local fake Anthropic API (*done: `pnpm test`, `pnpm e2e`*) | no key available; deterministic | a live smoke test needs a user key |
| No mock implementations in the shipped app | brief forbids placeholders in delivered features | none |
| Spend caps and recursion guards on by default | brief, section 10 | legitimate pipelines may hit caps |
| Call cost shown in USD from a user-editable price table | prices change | displayed cost differs from the bill |
| Limits: 2,000 messages per request, 200 KB per message, 10 MB body | bounded memory | clients must send patches |
| Pipeline and rule depth limit 3 | stops loops and runaway spend | deeper chains are cut |
| Product duplicate key is brand plus model; no currency conversion | avoids wrong merges and invented rates | manual merges; no cross-currency comparison |
| Keep the last 14 backups | bounded disk | older restore points lost |
| Wishlist seeded and enabled at first run | the brief says to identify automatically | unwanted model calls; disable the rules |

Process rulings: no pull request before a first branch existed in the empty repository; the
specification task used a general-purpose agent; no first-prompt picker or brainstorming step, since
the brief forbids requesting input.

## Specification goal (goals/ai-session-intelligence-spec.md)

Its stack, storage, worker, Docker deployment, collections, Anthropic SDK and fake-API rulings are the
ones above. Further rulings:

| Ruling | Why | Cost if wrong |
|---|---|---|
| The specification was written by the main session, not a worker | one file; a worker adds only overhead | none |
| Work on the session branch instead of `task/T1` | session instructions allowed no other branch | branch rename |

## Limitations recorded

- Never run against the live Anthropic API: AI paths are tested only against the local fake
  (`tests/ai/fake-anthropic.ts`).
- The SDK sends the API key as `Authorization: Bearer`.
- Tests are written: `pnpm test` (Vitest) and `pnpm e2e` (browser smoke test). The rulings above about
  writing tests last record the build order.
- Specification step (historical): no code; the Claude Code exporter was not included (it now exists in
  `integrations/claude-code`); no live API verification.
- The specification's review fixes were checked by their writer only.
- Build debt noted in the build goal: inline table cell editing and column resize, drag between
  composer groups, semantic result cache, collection status transitions.

## Changes from the specification made during the build

- Plain numbered SQL migrations over better-sqlite3 instead of Drizzle: the schema already existed as SQL. Cost if wrong: add a Drizzle schema later.
- One package (`src/shared`, `src/server`, `src/web`) instead of the apps/packages workspace: less configuration. Cost if wrong: move folders.
- Biome for linting and formatting.
- API key support and tests were built last, at the owner's request.
