# command-center — project guide for Claude

## Area rules and hooks

- `.claude/rules/` — rules that load only when a matching file is read or edited: `server.md`, `ai.md`,
  `migrations.md`, `web.md`. When planning without touching those paths, read the file yourself.
- `.claude/agents/` and `.claude/skills/` — agents and skills synced from the `ai-config` skeleton
  (`.claude/skeleton.lock.json`); `maker` picks from the agents. This file wins over them, and a command they name that
  this project lacks (`npm`, `npx`, ESLint, Prettier) means the matching row under "Commands".
- `.claude/hooks/` — the session hooks wired in `.claude/settings.json`:
  `cloud-bootstrap.sh` (recent commits and the wiki index at start; installs RTK in a cloud session),
  `guard.mjs` and `rtk.mjs` (see "Session memory, context and tools"),
  `compact-state.sh` and `compact-instructions.md` (what a compaction must keep, and the git state printed after it),
  `format-edit.mjs` (formats each edited file) and `stop-check.mjs` (format, lint and type-check of changed
  files before a turn ends; blocks once); these files are copied from the `ai-config` skeleton.

## Commands

The `verify` skill runs these rows top to bottom. The repository has no CI, so they are the only checks.

| Check      | Command                          |
| ---------- | -------------------------------- |
| Install    | `pnpm install --frozen-lockfile` |
| Lint       | `pnpm lint`                      |
| Type-check | `pnpm typecheck`                 |
| Build      | `pnpm build`                     |
| Test       | `pnpm test:changed`              |

`pnpm lint` also checks formatting; `pnpm format` fixes both. Every test: `pnpm test`.

## Coding conduct

From [multica-ai/andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills) (MIT), added at the
owner's request on 2026-12-30 after a comparison found these rules missing or only partly stated. Other rules in this
file, the repository's skills and the mode words win over this section.

- State your assumptions before coding. If a request has two readings, show both.
- Name a simpler approach when one exists.
- No abstraction for single-use code, no unasked configurability, no error handling for impossible cases.
- If 200 lines could be 50, rewrite them. Ask: would a senior engineer call this overcomplicated?
- Change only the lines the request needs, and match the existing style.
- Remove the imports, variables and functions your change orphaned. Mention other dead code; do not delete it.
- A refactor keeps the tests passing before and after.
- For multi-step work, plan each step as `[step] → verify: [check]`.

## Session memory, context and tools

- `docs/wiki/` is the memory between sessions: `INDEX.md` lists the pages, `STATE.md` holds decisions in force, failed
  approaches and next steps. Read both before you start. Update `STATE.md` in the pull request that changes one of them;
  link to the ledger or ADR that owns a fact instead of copying it. Pull request review is the memory audit.
- Send noisy exploration and full test logs to a subagent, so the main thread keeps its context.
- In a long session, call `check_my_health` (`context-rot-detection` in `.mcp.json`) after about 40 tool calls and before a
  risky step. Its score is an estimate from the numbers you pass. On a low score, update `STATE.md`, then compact.
- Look up a library's current API with Context7 (`.mcp.json`) before relying on memory. Its queries leave the machine:
  send library names and general questions, never code, names or data from this repository.
- End a reply that changed files with a short list that fits a phone: files changed, checks passed or failed, pull request
  link. No raw diffs.
- Hooks in `.claude/hooks/`: `guard.mjs` refuses `rm -rf` on kept files, force pushes, and edits to `.env` files or applied
  migrations; never work around it. `rtk.mjs` shortens the output of `git status`, `ls`, installs and similar commands; add
  `| cat` for the full output.

## Session cost (user 2027-01-01: "Do the same optomisation across all attached tepos"; incident: furniture-builder run 9, about 115M cached tokens)

- While fixing, run only the tests of the changed areas. The full suite and any browser run happen once, on the final
  code, in CI.
- No polling: never `sleep` and re-read a log. Run a long command in the background and wait for its notification.
- In a long run, hand the test phase to a fresh session or subagent with a short brief (branch, changed files, checks).
- Audit the whole codebase once a month or when the user asks; other audit runs cover the files changed since the last
  audit.
