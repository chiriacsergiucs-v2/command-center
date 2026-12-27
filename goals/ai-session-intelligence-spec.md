# Goal: AI Session Intelligence — product specification (step 1)

## Description
Deliver the product specification for the AI Session Intelligence & Prompt Studio app, written to docs/spec/ai-session-intelligence.md.
In scope: requirements per master-prompt section, missing capabilities and edge cases, architecture, database schema, UX, and a decision ledger.
Out of scope: any code, tests, scaffolding, build, deployment, or pull request for implementation (later goals).
Done when: the spec file exists and every ask A1-A8 is addressed in it, verified by the checks below.
Covers asks A1-A8.

## Context
  Request: 2026-12-27 — "goal runner create goal and run it for this prompt and this data, no tests u til step 1 done"
  Source artifact: https://claude.ai/artifact/1MiqWX8SUvpMLtTuKPZME6 (slug 02e4a870-f755-4ca9-b633-bdd27ee24267), master prompt verbatim.
  Objective: produce the step-1 spec (master prompt section 13, steps 1-5 of the lifecycle) only.
  Project profile: instructions (CLAUDE.md/AGENTS.md) — not found; skills/agents dir — not found; CI config — not found; package manifest — not found (repo empty, no commits, no remote branches); goal path — not defined, used goals/; hooks — not found; landing rules — not found.
  Tests answer: Skip tests. User instruction: "no tests until step 1 done". Each PR states the skip. Tests begin in a later goal.
  Decided / Rulings:
    Ruling: stack = one TypeScript package, Hono server, Vite+React web, zod shared contracts — decided by user-level brief — cost if wrong: rework of spec sections 3-5.
    Ruling: storage = SQLite + Drizzle migrations + FTS5 — same — cost if wrong: schema section rewritten.
    Ruling: in-process job worker with persisted jobs and retries — same — cost if wrong: architecture section.
    Ruling: deploy = Docker image, self-hostable, no paid services — same — cost if wrong: deployment section.
    Ruling: collections are the universal store; Wishlist Validator is a seeded collection template, not separate code — same — cost if wrong: data model.
    Ruling: Anthropic SDK with user key encrypted at rest; structured outputs for extraction; default model claude-opus-5-6 (user-changeable) — same — cost if wrong: security and AI sections.
    Ruling: tests run against a local fake Anthropic API (no key available in this environment) — same — cost if wrong: test strategy note only.
    Ruling: no project agents exist, so maker picks general-purpose — repo has no .claude/agents — cost if wrong: none for a single task.
    Ruling: no first-prompt picker and no brainstorming skill used — master prompt forbids requesting input — cost if wrong: none.
    Ruling: no PR possible until a first branch is pushed to the empty repo; the first push becomes the base — cost if wrong: PR order.
  Flows: spec (the single task; no project flow exists). Cost class: cheap. Runs: main session or general-purpose worker.
  Commands: none defined by the project. Goal-local evidence commands (shell, not project commands): `test -f`, `grep -q`. Class cheap. Runs: repo root. Scope: docs/spec/ai-session-intelligence.md.
  Hard rules the work touches: none defined by the project.
  Stop conditions: destroying data or files; a security-sensitive action; an unknown fact (write `open question` in the spec, never guess); a check failing outside the work.

## Asks
  A1. Written requirements for every section 2-14 of the master prompt, traceable by section number.
  A2. Missing capabilities and edge cases identified, with a decision for each (in the spec).
  A3. Architecture: components, data flow, ingestion, rules engine, collections, prompt studio, execution, jobs, security, deployment.
  A4. Database schema: tables, columns, keys, constraints, FTS5 index, migrations approach, backup and restore approach.
  A5. UX: screens or flows for dashboard, collections, rule builder, prompt studio (editor, library, snippets, composer, preprocessing view), settings, and responsive layout.
  A6. Coverage map: each master-prompt bullet mapped to a spec section, or marked open with a reason.
  A7. Decision ledger: every autonomous decision, trade-off and limitation recorded (master prompt section 13).
  A8. Definition-of-done map: each item of master prompt section 14 mapped to the spec section that delivers it.

## Tasks
| ID | Title | Files | Needs | Example | Flow | Checks | Agent | Status |
|---|---|---|---|---|---|---|---|---|
| T1 | Write the product specification | docs/spec/ai-session-intelligence.md | — | none (empty repo) | spec | C1-C5 | general-purpose — single task, sequential plan, no maker needed — built-in | todo |

## Checks
C1: the spec file exists.
- Command: `test -f docs/spec/ai-session-intelligence.md`
- Fix agent: general-purpose

C2: every ask A1-A8 is referenced in the spec.
- Command: `for i in 1 2 3 4 5 6 7 8; do grep -q "A$i\b" docs/spec/ai-session-intelligence.md || { echo "missing A$i"; exit 1; }; done`
- Fix agent: general-purpose

C3: database schema is present (CREATE TABLE statements and an FTS5 definition).
- Command: `grep -qi 'create table' docs/spec/ai-session-intelligence.md && grep -qi 'fts5' docs/spec/ai-session-intelligence.md`
- Fix agent: general-purpose

C4: UX section covers dashboard, collections, rule builder, prompt studio and responsive layout.
- Command: `grep -qi 'dashboard' docs/spec/ai-session-intelligence.md && grep -qi 'rule builder' docs/spec/ai-session-intelligence.md && grep -qi 'prompt studio' docs/spec/ai-session-intelligence.md && grep -qi 'responsive' docs/spec/ai-session-intelligence.md`
- Fix agent: general-purpose

C5: decision ledger section exists with at least one Ruling line.
- Command: `grep -qi 'decision ledger' docs/spec/ai-session-intelligence.md && grep -q 'Ruling:' docs/spec/ai-session-intelligence.md`
- Fix agent: general-purpose

C6: coverage map and definition-of-done map are complete (A6, A8 content judged by a non-writer).
- Evidence: a reviewer who did not write the spec reads it and confirms every master-prompt bullet in sections 2-14 appears in the coverage map or is marked open with a reason, and every section-14 item maps to a spec section.
- Fix agent: general-purpose

### Results
| Command | Scope | SHA | Result | Time |
|---|---|---|---|---|
| C1-C5 | docs/spec/ai-session-intelligence.md | pre-commit working tree | pass | 2026-12-27 |

## Limits
Max loops: 5 unless the project sets another.

## Log
- goal created by goal-builder; no tests; nothing run beyond discovery.
- Ruling: T1 written inline by the main session — one file, a worker would add only brief cost — cost if wrong: none.
- Ruling: branch is wtf_is_dis/magical-thompson-vq1miq, not task/T1 — session instructions allow no other branch — cost if wrong: branch rename.
- T1 verified; C1-C5 pass. C6 review interrupted once by user (model switch), rerun.
- debt: no draft PR — remote has no base branch.
- C6 review ran once (non-writer): 17 blocking findings. Fix wave 1 applied; SQL executes and deletes cascade cleanly; C1-C5 pass again.
- debt: fix wave 1 was checked by the writer only (runner rule: one review).
