---
paths:
  - 'src/server/**'
  - 'src/shared/**'
---

# Server

From `docs/decisions.md`, `docs/api.md` and `src/server/app.ts`; loaded when a matching file is read or edited.

- One package: `src/shared`, `src/server`, `src/web`. Request schemas live in `src/shared` or next to their route.
- A feature is a `Module` mounted by `createApp` under `/api`. It requires a signed-in user unless it is marked `public`.
- Expected failures are `AppError` with one of its statuses; the app turns `ZodError` into 422. Never return a raw error.
- Collections are the single extraction store: do not add a second one.
- User-supplied regular expressions run on RE2 or a time-budgeted engine.
- Import limits stay: 2,000 messages, 200 KB, 10 MB.
- No mock implementation ships in the app.
- A changed endpoint updates `docs/api.md`, or `docs/openapi.yaml` for `/api/v1/...`.
