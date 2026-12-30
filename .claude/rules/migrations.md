---
paths:
  - 'migrations/**'
  - 'src/server/db.ts'
---

# Migrations

From `docs/decisions.md` and `src/server/db.ts`; loaded when a matching file is read or edited.

- Plain numbered SQL files over `better-sqlite3`; no Drizzle or other ORM.
- An applied migration is never edited: its checksum is stored and a changed file stops the server. Add the next number.
- Migrations run at start inside a transaction with foreign keys off, after a copy of the database is made.
- Index a new foreign key: a delete otherwise scans the whole child table.
