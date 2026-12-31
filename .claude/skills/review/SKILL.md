---
name: review
description: Read-only review of a diff (branch, uncommitted work or pull request) against its acceptance list and the project rules, findings by severity. Use on "review this", "is this ready", and before a pull request is marked ready or merged. Do not use to fix findings (use build).
---

# Review

Default is read-only. The reviewer should not be the author; if no separate agent is available, say the review was
in-context.

1. **Scope:** `git status`, `git diff origin/<default>...HEAD` or the pull request diff. If it cannot be read, say so.
2. **Plan:** open the decision record or request. Map every acceptance item to the code and test that prove it; no
   evidence means unmet.
3. **Checks:** run `verify`, or confirm a green run on this exact revision. No approval on red.
4. **Read the change:** correctness and edge cases, error handling, races, authorization, tests that were weakened or
   deleted, scope creep, new dependencies, docs made stale. Skip what formatters and linters enforce.
5. UI changes: also apply the project's UI review and accessibility skills. Auth, logging or personal data: also run
   `security-review`.
6. **Report:** verdict; blocking issues with `file:line`, trigger, consequence and smallest fix; suggestions;
   unknowns; an item-evidence-met table. Separate facts from preferences.
