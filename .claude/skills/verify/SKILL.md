---
name: verify
description: Run the project's full verification exactly as listed in the Commands table of CLAUDE.md and report pass or fail with evidence. Use on "verify", "run the checks", "does it pass", or before work is declared done or shipped. Do not use for a code review (use review).
---

# Verify

The **Commands** table in `CLAUDE.md` is the only place that knows the commands.

1. Run `bash .claude/skills/verify/verify.sh` (`quick` = lint and type-check only; `--install` forces the Install row).
2. Exit code 2 means the table is missing or incomplete. Do not guess: read the package scripts and CI workflow, run
   each candidate, then write the rows into `CLAUDE.md`.
3. A failure is fixed at its cause. Never skip or delete tests, loosen lint or compiler rules, or silence types.
4. Compare with the CI workflow. If CI runs a check the table lacks, say so.
5. Report one line per row with the command's last lines. Say "verified" only if every row passed, only for the rows
   that ran, and name the revision they covered. Read results from the exit code, never through a pipe.
