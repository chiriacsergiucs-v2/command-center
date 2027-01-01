# State

At most 60 lines: a session reads this page after a compaction. Remove what is no longer true. A fact owned by a ledger
or an ADR is linked, not copied.

## Decisions in force

- Decisions: [`docs/decisions.md`](../decisions.md).
- Agent tooling uses free tools only (user, 2026-12-30): this wiki instead of a hosted memory server, and no
  Supercompress, which sends session content to a paid service.
- Checks cover only what a change affects (user, 2026-12-30): `pnpm check`. Files that tests reach without importing them
  are listed in `vitest.config.ts` (`forceRerunTriggers`).
- Agents and skills are synced from the ai-config skeleton (core and react-web packs), without its shared `CLAUDE` rules
  and hooks (user, 2026-12-31).
- `maker` has its picks checked by `maker-counter` when it assigns agents to three or more tasks of a goal (user,
  2026-12-31). The check suggests; `maker` decides; nobody edits an agent file from its log without the user's approval.

## Failed approaches

- RTK rewrites `pnpm lint` and `npm run lint` to its own ESLint call, which is not the repository's check.
  `.claude/hooks/rtk.mjs` keeps lint, format, type-check, build and diffs away from it.

## Next steps

- Confirm in a session opened on this repository alone that the hooks and `.mcp.json` servers load. They were only run by
  hand (2026-12-30).
- Open owner decisions from the audits (2026-12-31, 2027-01-01): retention of derived text after a session is deleted;
  whether deleted sessions may return; protected text in the audit log; a first-run setup token; export without a
  password; a retention or quota limit on token pushes. The pull requests of those runs give the details.
- The owner does not want a Render deployment (pull requests 4 and 5).
