---
name: debug
description: Find and fix the root cause of a bug or failing check: reproduce, isolate, prove the cause, fix with a regression test, verify. Use on "debug this", "this is broken", "why does X fail" or a pasted stack trace.
---

# Debug

1. **Symptom:** expected, actual, since when, how triggered, exact error. Too vague to reproduce: ask one question.
2. **Environment first:** runtime version, environment file, services up, migrations applied, stale build output.
3. **Reproduce** with the smallest command or a failing test. If you cannot, report what you tried; do not fix what you
   cannot see.
4. **Isolate** by bisecting package, module, input and commit. One hypothesis at a time, tested with evidence.
5. **Prove** the cause in plain words: what, where, why it produces the symptom.
6. **Fix at the cause**, minimally. No blanket try/catch, retries or sleeps to hide a race, or loosened types.
7. **Regression test** that fails before the fix and passes after; show both.
8. **Verify**, remove debug logging, report symptom, cause, fix, test and where similar bugs may exist.

Three failed attempts: stop and report what is known, ruled out and next. Never log secrets or personal data.
