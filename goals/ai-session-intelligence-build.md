# Goal: AI Session Intelligence — build the application

## Description
Build the app specified in docs/spec/ai-session-intelligence.md: ingestion, rules, collections, Wishlist, Prompt Studio, execution, postprocessing, cross-session intelligence, dashboard, deployment.
Order: everything that needs no API key first. The API key, live Anthropic calls and all tests come in the last step.
Done when: master prompt section 14 works, verified by the last step's tests.

## Context
  Request: 2026-12-27 — "defer api key and tests till the last step" (answer to "What next?" after step 1).
  Project profile: no CLAUDE.md, no project agents or skills, no CI. Commands are defined by T1 (typecheck, build).
  Tests answer: all tests in the last step (T8). Earlier tasks are checked by typecheck and build only.
  Decided / Rulings:
    Ruling: "defer api key" = key storage screen, key entry and every live Anthropic call path are built in T7, last before tests — user's words — cost if wrong: reorder T7.
    Ruling: plain numbered SQL migrations over better-sqlite3 instead of Drizzle — the spec already holds the schema as SQL; a second TS copy would drift — cost if wrong: add Drizzle schema later.
    Ruling: stay on branch wtf_is_dis/magical-thompson-vq1miq; no PR (no base branch) — cost if wrong: history split later.
  Commands: `pnpm typecheck` (cheap), `pnpm build` (heavy), `pnpm test` (T8 only).
  Stop conditions: destroying data or files; security-sensitive action; unknown fact.

## Tasks
| ID | Title | Needs | Status |
|---|---|---|---|
| T1 | Foundation: workspace, migrations, auth, audit, jobs, server, web shell | — | verified |
| T2 | Ingestion API, manual import, sessions, search | T1 | verified |
| T3 | Rule engine (deterministic), collections, Wishlist seed, reprocess | T1 | verified |
| T4 | Prompt Studio: library, versions, protection, snippets, composer, preprocessing | T1 | verified |
| T5 | Web screens for T2-T4 and dashboard | T2 T3 T4 | verified |
| T6 | Cross-session intelligence, backup/restore, export/delete, Docker, API docs | T5 | verified |
| T7 | API key, Anthropic execution, AI actions, postprocessing, spend caps | T6 | verified |
| T8 | All tests, fixes, final verification | T7 | verified |

## Log
- T1 verified: typecheck, build, one boot (healthz 200). Written inline.
- Ruling: one package (src/shared, src/server, src/web) replaces the apps/packages layout in spec 3.2 — less configuration, same module boundaries — cost if wrong: move folders.
- T2-T4 run as three parallel general-purpose workers on disjoint folders.
- T2-T5 verified: typecheck, build, endpoints answer, 7 screens render at 1280 and 360 px without overflow. Behaviour is not tested yet (T8).
- debt for T6: session bulk actions, re-run rules, extracted items on a session; settings data/account/audit sections.
- debt: inline table cell editing and column resize; drag between composer groups; semantic result cache (E7); collection status transitions.
- T6 verified: typecheck, build, pages render. Claude Code push script verified by its worker against the built server. Docker build and CLI restore not yet run (T8).
- T7 verified: live model paths against the fake API only.
- T8 verified: 194 tests, browser run at 1280 and 360 px, image build and backup/restore inside the container. Final review found 8 blocking defects; all fixed with tests (not re-reviewed).
- debt: never run against the live Anthropic API; inline cell editing and column resize; drag between composer groups; semantic result cache (E7); status transitions; executions that only retrieved a deleted session keep their output; a hand-edited title or dedupe field can yield a second item on reprocess; web bundle over 500 kB.
