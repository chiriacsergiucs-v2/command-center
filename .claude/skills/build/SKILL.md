---
name: build
description: Default implementation flow for one request (normal, ff and auto modes): read, ask only when unsure, build the smallest slice, check, record, commit, open a pull request. Use when asked to implement, fix or change something. Do not use for a read-only review (use review) or a root-cause hunt (use debug).
---

# Build

`CLAUDE.md` wins over this file. A mode word (`ff`, `auto`) applies to that one request only.

| Gate      | normal (default)          | `ff`                                  | `auto`                      |
| --------- | ------------------------- | ------------------------------------- | --------------------------- |
| Questions | only when confidence is low | only when confidence is low         | none; a stop condition instead |
| Checks    | all                       | type-check, lint, build, format       | all                         |
| Landing   | ready pull request        | after the user approves the change list | merge once CI is green     |

1. **Read the request** in the user's words, then only the code it touches. List every distinct ask.
2. **Plan record.** If the change needs a decision record under the project's rules (model, schema, network or API
   boundary), stop and use `new-adr` or ask.
3. **Questions.** One batch with the choice picker, at most 4, recommended option first, only on choices that change
   what gets built. Decide the obvious ones and list them under **Decided**. Never invent a domain, legal, physical or
   provider fact.
4. **Build** on a work branch, never on the default branch. Smallest slice that does what was asked.
5. **Check** with the `verify` skill (or the light set for `ff`). Fix causes, never checks.
6. **Record** the work where the project tracks it, with the evidence you ran.
7. **Commit**, push, open a pull request with the checks' output and how the change was verified. Get `review` from a
   separate agent.
8. **Land.** Merge only on the user's instruction; the `ff` or `auto` word is that instruction for its request. Never
   force-push the default branch or work around a refused push or merge.
9. **Reply:** where to click and whether it is live, **Decided**, **Skipped this iteration** (each with blocker, what
   unblocks it, cost S, M or L). Pushed, merged, deployed and live-verified are separate statements.

## Stop conditions (`ff` and `auto`)

A decision record is needed; data would be deleted or rewritten; a fact is unknown; a check fails and the cause is not
yours to fix; the push is refused; (`auto`) low confidence on what to build.
