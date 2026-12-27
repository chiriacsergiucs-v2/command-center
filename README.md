# command-center

Self-hosted AI session intelligence and prompt studio: ingest AI coding sessions, search them, run
rules over them, collect items, and manage versioned prompts. One Node process serves the API, the
web app and the job worker; data lives in one SQLite database.

AI features (running prompts, AI rule actions and semantic conditions, AI pipeline steps, editor
actions, answers to questions) need an Anthropic API key, entered under Settings, Anthropic. Without
one, deterministic features work and AI work is skipped or refused, never faked. A monthly spend
limit (default 20 USD) and a per-execution token cap (default 200000) are checked before every call.
Automated tests are not written yet, and the Anthropic integration has not been run against the live
API.

## Run locally

Needs Node 22+ and pnpm (`corepack enable`). `argon2` and `better-sqlite3` are native modules.

```sh
pnpm install
pnpm build
pnpm start          # http://localhost:3000
```

Run from the repository root: `migrations/`, `dist/web` and `data/` are resolved from the working
directory. The first visit creates the single owner account (password of 10+ characters), so do it
before anyone else can reach the port.

Development: `pnpm dev` (API, reloads) and `pnpm dev:web` (Vite, proxies `/api` to port 3000).
Type check: `pnpm typecheck`.

## Deploy with Docker

```sh
docker compose up -d --build
```

The app listens on port 3000 and keeps its data in the `app-data` volume (`/data`). Migrations run at
start; `/healthz` is the health check.

### HTTPS

The app serves plain HTTP and does not terminate TLS. `compose.yaml` publishes port 3000 on all
interfaces with `SECURE_COOKIES=0`, which suits a trusted machine only. Before exposing it:

1. Put a TLS reverse proxy (Caddy, nginx, Traefik) in front.
2. Set `SECURE_COOKIES: '1'` in `compose.yaml` (login then works only over HTTPS).
3. Publish the port on loopback only: `ports: ['127.0.0.1:3000:3000']`.

Behind a proxy, the login rate limit (10 per 15 minutes) is counted per connecting address, so all
users share the proxy's bucket.

## Backup and restore

The server writes a backup every 24 hours of uptime to `DATA_DIR/backups` and keeps the last 14.
You can also create and download them through the [data endpoints](docs/api.md#data). Backups are
full database copies, including your conversations and password hash: store them accordingly.
Copy them off the machine; a backup in the same volume does not survive losing the volume.

```sh
# local
node dist/server/cli.js backup
node dist/server/cli.js restore data/backups/app-YYYYMMDD-HHMMSS.db    # stop the server first

# Docker
docker compose exec app node dist/server/cli.js backup
docker compose stop app
docker compose run --rm app node dist/server/cli.js restore /data/backups/app-YYYYMMDD-HHMMSS.db
docker compose start app
```

Use the same `DATA_DIR` as the server. Restore checks the file's integrity, refuses a backup written
by a newer version, and keeps the previous database as `app.db.before-restore-<timestamp>`.

## Environment variables

From `src/server/config.ts` and `src/server/anthropic`:

| Variable | Default | Meaning |
|---|---|---|
| `DATA_DIR` | `data` (image: `/data`) | database and backups |
| `PORT` | `3000` | HTTP port |
| `SECURE_COOKIES` | off | `1` marks the session cookie `Secure` |
| `MIGRATIONS_DIR` | `migrations` | SQL migration files |
| `WEB_DIR` | `dist/web` | built web app |
| `APP_MASTER_KEY_FILE` | | file holding the master key that encrypts the stored API key |
| `APP_MASTER_KEY` | | the master key itself, if no file is given (16+ characters) |
| `ANTHROPIC_BASE_URL` | Anthropic API | another API address, for example a local fake |

Without `APP_MASTER_KEY_FILE` or `APP_MASTER_KEY`, a random key is generated once into
`DATA_DIR/master.key` (mode 0600). That protects a copied database or backup, not a copy of the whole
data directory; for that, keep the master key elsewhere. If the master key is lost or changed, enter
the API key again (this is also how to rotate it). `ANTHROPIC_API_KEY` is not read.

## Push sessions

Create a token under Settings, API tokens, then send `session-export/v1` documents to
`POST /api/v1/ingest/sessions`. For Claude Code there is a ready command:
[integrations/claude-code](integrations/claude-code/README.md).

## Documentation

- [Ingestion API (OpenAPI 3.1)](docs/openapi.yaml)
- [Other endpoints](docs/api.md)
- [Decisions](docs/decisions.md)
- [Product specification](docs/spec/ai-session-intelligence.md) (describes the target, not only what is built)
