---
paths:
  - 'src/web/**'
---

# Web app

From `docs/api.md` and `src/web/api.ts`; loaded when a matching file is read or edited.

- Calls go through `src/web/api.ts`, which adds the `x-csrf-token` header and throws `ApiError`.
- Import schemas and types from `src/shared`, never from `src/server`.
