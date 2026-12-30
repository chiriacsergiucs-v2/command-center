---
paths:
  - 'src/server/anthropic/**'
  - 'src/server/ai*.ts'
  - 'src/server/executions/**'
  - 'src/server/postprocessing/**'
  - 'src/server/rules/**'
  - 'tests/ai/**'
---

# AI calls

From `docs/decisions.md` and `README.md`; loaded when a matching file is read or edited.

- The monthly spend limit and the per-execution token cap are checked before every call; recursion guards (pipeline and
  rule depth 3) stay on by default.
- Without an API key, AI work is skipped or refused, never faked.
- The API key is stored encrypted (AES-256-GCM); the master key stays outside the database. Never log or return it.
- A batch submission that was not confirmed stays reserved against the limit.
- Cached answers carry the sessions they came from.
- Tests use the local fake `tests/ai/fake-anthropic.ts`, never the live API.
