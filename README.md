# command-center

Self-hosted AI session intelligence and prompt studio: ingest AI coding sessions, search them, run
rules over them, collect items, and manage versioned prompts. One Node process serves the API, the
web app and the job worker; data lives in one SQLite database.

AI features (running prompts, AI rule actions and semantic conditions, AI pipeline steps, editor
actions, answers to questions) need an Anthropic API key, entered under Settings, Anthropic. Without
one, deterministic features work and AI work is skipped or refused, never faked. A monthly spend
limit (default 20 USD) and a per-execution token cap (default 200000) are checked before every call.
To keep running costs down, background work uses its own cheaper model, identical requests are
answered from a cache, and background batches (half price, up to 24 hours) can be switched on; see
[docs/api.md](docs/api.md#anthropic-settings).
The Anthropic integration has only been tested against a local fake, never against the live API. The
SDK sends the key as `Authorization: Bearer`.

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
Type check: `pnpm typecheck`. Tests: `pnpm test`. Browser tests: `pnpm e2e` (after `pnpm build`).

## Deploy with Docker

```sh
docker compose up -d --build
```

The app listens on `127.0.0.1:3000` on the host only and keeps its data in the `app-data` volume
(`/data`). Migrations run at start; `/healthz` is the health check.

### Exposing it behind HTTPS

The app serves plain HTTP and does not terminate TLS, and until the owner account exists anyone who
reaches it can create it. Keep the loopback publish in `compose.yaml`, and:

1. Create the owner account first, locally or through an SSH tunnel (`ssh -L 3000:127.0.0.1:3000 host`).
2. Set `SECURE_COOKIES: '1'` in `compose.yaml` (login then works only over HTTPS).
3. Put a TLS reverse proxy (Caddy, nginx, Traefik) in front, forwarding to `127.0.0.1:3000`. With
   Caddy on the host: `caddy reverse-proxy --from app.example.com --to 127.0.0.1:3000`.

A proxy running in its own container cannot reach the host's loopback: add it to the same compose
network, forward to `app:3000`, and remove the `ports` entry.

Behind a proxy, the login rate limit (10 per 15 minutes) is counted per connecting address, so all
users share the proxy's bucket.

## Backup and restore

The server writes a backup to `DATA_DIR/backups` whenever the newest one is older than 24 hours
(checked at start and hourly) and keeps the last 14.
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

## Deploy to Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/chiriacsergiucs-v2/command-center)

`render.yaml` creates one paid web service with a 1 GB disk at `/data`. Open the service address as soon as it is live and create your account: until you do, anyone who reaches the address can. Backups stay on the same disk, so download copies from Settings.

## License

MIT, see [LICENSE](LICENSE).
