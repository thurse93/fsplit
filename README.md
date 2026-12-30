# fsplit

A privacy-first, offline-capable, end-to-end encrypted bill splitting app with no user accounts.

Create a group, share a link, and split expenses with friends or travel partners—even without an internet connection.
Everything is encrypted in the browser before it ever reaches the server, and the entire app ships as a single
lightweight container or Go binary.

## Features

- **Zero accounts, zero sign-up:** Share a group via link or QR code; no logins, passwords, or email addresses.
- **End-to-end encrypted ("Blind Server"):** Group names, participants, expenses, and balances are encrypted client-side
  with AES-256-GCM before syncing.
- **Local-first PWA:** Works completely offline using IndexedDB and a local outbox; syncs automatically when back online
  and updates silently in the background.
- **Flexible splitting & minimal settlements:** Supports equal, exact amount, and share-based splits, plus automatic
  debt simplification.
- **Mobile-first UI:** Designed for one-handed smartphone use with automatic dark mode (`prefers-color-scheme`) and
  multi-language support (English, German).
- **Simple to self-host:** Single distroless container (or single static Go binary) with SQLite by default and optional
  PostgreSQL for horizontal scaling.

## How It Works & Security Model

`fsplit` follows a **"link is the password"** model:

```text
[https://fsplit.example.com/#v1](https://fsplit.example.com/#v1).<secret>
```

1. **Secret stays in the browser:** The group secret lives in the URL fragment (`#...`), which browsers never transmit
   to servers or reverse proxies.
2. **Client-side key derivation:** Using WebCrypto (`HKDF-SHA-256`), the browser deterministically derives three
   independent values from the secret:
    - `groupId` — public group identifier used in API paths.
    - `encKey` — non-extractable `AES-256-GCM` key for encrypting and decrypting event payloads (bound via AAD to
      protocol version, `groupId`, and `eventId`).
    - `accessToken` — sent as a Bearer token; the server stores only its `SHA-256` hash.
3. **Blind server:** The server stores only an append-only log of opaque encrypted event envelopes and sequence
   numbers. It cannot read group names, participants, currencies, or amounts.

### Intentional Trade-offs

- **No link recovery:** If every participant loses the group link (and local browser data), the data cannot be decrypted
  or recovered—not even by the server operator.
- **Equal trust inside a group:** Anyone with the link can view and edit the group. There are no user roles, read-only
  links, or member removals/bans.
- **No permanent cloud sync of your group list:** Opened groups are bookmarked locally on each device. A one-time link
  export/import is built in for moving to a new device.

## Quick Start (Self-Hosting)

Release container images, once published, are available from GitHub Container Registry:

```text
ghcr.io/thurse93/fsplit:latest
```

> [!TIP]
> For production deployments, pin a specific release tag (e.g., `ghcr.io/thurse93/fsplit:v1.0.0`) or digest
> instead of `:latest`. A private package requires GHCR authentication and package read access.

### 1. Local / Quick Trial (SQLite)

Create a `compose.yml` to try `fsplit` locally on `http://localhost:8080`:

```yaml
services:
  fsplit:
    image: ghcr.io/thurse93/fsplit:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - fsplit-data:/app/data

volumes:
  fsplit-data:
```

Start the stack:

```bash
docker compose up -d
```

> [!NOTE]
> The container runs as a non-root user (UID/GID `65532`). Named Docker volumes work out of the box. If you use a host
> bind mount (e.g., `./data:/app/data`), make sure the host directory is writable by `65532:65532`:
> ```bash
> mkdir -p ./data && chown 65532:65532 ./data
> ```

### 2. Production with Traefik (HTTPS & Rate Limiting)

> [!IMPORTANT]
> **HTTPS is required in production.** Browsers only expose the WebCrypto API (`crypto.subtle`) and Service Workers in a
> Secure Context (`https://` or `localhost`). Accessing `fsplit` over plain HTTP on a non-localhost domain will not
> work.

Building on the Quick Start above, remove the `ports` mapping, attach the container to your Traefik network, and add
Docker labels for TLS, HSTS, API rate limiting, and request body size limits:

```yaml
services:
  fsplit:
    image: ghcr.io/thurse93/fsplit:latest
    restart: unless-stopped
    # Optional configuration
    # environment:
    #   FSPLIT_GROUP_TTL_DAYS: "365"
    #   FSPLIT_POPULAR_CURRENCIES: "EUR,USD,GBP,CHF"
    #   FSPLIT_ANNOUNCEMENT: "Scheduled maintenance on **Sunday 02:00 UTC**."
    volumes:
      - fsplit-data:/app/data
    networks:
      - proxy
    labels:
      - "traefik.enable=true"
      - "traefik.http.services.fsplit.loadbalancer.server.port=8080"

      # App & static PWA assets
      - "traefik.http.routers.fsplit.rule=Host(`fsplit.example.com`)"
      - "traefik.http.routers.fsplit.entrypoints=websecure"
      - "traefik.http.routers.fsplit.tls.certresolver=letsencrypt"
      - "traefik.http.routers.fsplit.service=fsplit"
      - "traefik.http.routers.fsplit.middlewares=fsplit-hsts"

      # API routes (rate-limited + body size cap matching backend's 256 KiB limit)
      - "traefik.http.routers.fsplit-api.rule=Host(`fsplit.example.com`) && PathPrefix(`/api`)"
      - "traefik.http.routers.fsplit-api.entrypoints=websecure"
      - "traefik.http.routers.fsplit-api.tls.certresolver=letsencrypt"
      - "traefik.http.routers.fsplit-api.service=fsplit"
      - "traefik.http.routers.fsplit-api.middlewares=fsplit-hsts,fsplit-api-ratelimit,fsplit-api-limit"

      # Middlewares
      - "traefik.http.middlewares.fsplit-hsts.headers.stsSeconds=31536000"
      - "traefik.http.middlewares.fsplit-hsts.headers.stsIncludeSubdomains=true"
      - "traefik.http.middlewares.fsplit-api-ratelimit.ratelimit.average=20"
      - "traefik.http.middlewares.fsplit-api-ratelimit.ratelimit.burst=40"
      - "traefik.http.middlewares.fsplit-api-limit.buffering.maxRequestBodyBytes=262144"

volumes:
  fsplit-data:

networks:
  proxy:
    external: true
```

#### Reverse Proxy Notes

- **Do not overwrite backend security or cache headers:** `fsplit` already sets `Content-Security-Policy`,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and tailored
  `Cache-Control` headers (`no-store` for API/healthz, `no-cache` for `index.html`, `sw.js`, and `manifest.webmanifest`,
  `immutable` for hashed assets). Overriding `Cache-Control` on `sw.js` or `index.html` can break automatic PWA updates.
- **Rate limiting:** Because `fsplit` has no user accounts, applying rate limiting on `/api` at the reverse proxy is
  strongly recommended for public instances.
- **Access logs & privacy:** URL fragments (`#v1.<secret>`) never reach Traefik. However, API requests carry
  `Authorization: Bearer <accessToken>`—ensure your proxy access logs do not log the `Authorization` header (Traefik
  drops it by default).

#### Legal Pages (Public Instances)

`fsplit` intentionally does not bundle privacy policy or legal notice templates, as those depend on your hosting setup, reverse proxy, and access log configuration.
For public instances, set `FSPLIT_PRIVACY_URL` and/or `FSPLIT_IMPRINT_URL`.

Hosting these pages on a **separate domain or subdomain** (e.g., `https://legal.example.com/privacy`)
is recommended over sharing the app's origin: it avoids any interaction with the PWA Service Worker's `navigateFallback`
and ensures installed mobile PWAs open the links in a native in-app browser overlay with a built-in close button.

### 3. Optional: PostgreSQL Backend

For multi-instance deployments or existing PostgreSQL infrastructure, replace the SQLite volume
with PostgreSQL configuration and a Docker secret for the password:

```yaml
services:
  fsplit:
    image: ghcr.io/thurse93/fsplit:latest
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
    environment:
      FSPLIT_POSTGRES_DSN: "postgres://fsplit@postgres:5432/fsplit?sslmode=disable"
      FSPLIT_POSTGRES_PASSWORD_FILE: /run/secrets/fsplit_pg_password
    secrets:
      - fsplit_pg_password
    networks:
      - proxy
      - internal
    # Add the same healthcheck and Traefik labels as in step 2

  postgres:
    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: fsplit
      POSTGRES_USER: fsplit
      POSTGRES_PASSWORD_FILE: /run/secrets/fsplit_pg_password
    secrets:
      - fsplit_pg_password
    volumes:
      - fsplit-pgdata:/var/lib/postgresql/data
    networks:
      - internal
    healthcheck:
      test: [ "CMD-SHELL", "pg_isready -U fsplit -d fsplit" ]
      interval: 10s
      timeout: 5s
      retries: 5

secrets:
  fsplit_pg_password:
    file: ./secrets/pg_password.txt

volumes:
  fsplit-pgdata:

networks:
  proxy:
    external: true
  internal:
    internal: true
```

> [!TIP]
> For shared database servers, create a dedicated unprivileged PostgreSQL role confined to its own schema (see
`scripts/dev-postgres.sh` for a least-privilege SQL template) and enable TLS (`sslmode=verify-full` or
`sslmode=require`).

### Running Without Docker (Single Binary)

If you build the binary locally (`make build`), it embeds the entire frontend and can be run directly:

```bash
FSPLIT_LISTEN_ADDR=127.0.0.1:8080 ./build/fsplit
```

## Configuration

All runtime settings are configured via environment variables. Configuration is validated fail-fast at startup.

| Variable                        | Default                                           | Description                                                                                                                   |
|:--------------------------------|:--------------------------------------------------|:------------------------------------------------------------------------------------------------------------------------------|
| `FSPLIT_LISTEN_ADDR`            | `:8080`                                           | HTTP listen address (`host:port` or `:port`).                                                                                 |
| `FSPLIT_SQLITE_PATH`            | `./data/fsplit.db`                                | Path to the SQLite database file (used when no `FSPLIT_POSTGRES_*` variable is set).                                          |
| `FSPLIT_POSTGRES_DSN`           | *(unset)*                                         | PostgreSQL URI (`postgres://...`) or libpq `key=value` string. Enables PostgreSQL mode.                                       |
| `FSPLIT_POSTGRES_PASSWORD`      | *(unset)*                                         | PostgreSQL password passed separately from the DSN (preserves spaces).                                                        |
| `FSPLIT_POSTGRES_PASSWORD_FILE` | *(unset)*                                         | Path to a file containing the PostgreSQL password (trailing `\r\n`/`\n` stripped; spaces preserved).                          |
| `FSPLIT_GROUP_TTL_DAYS`         | `365`                                             | Days of write inactivity before groups expire and are deleted (`0`–`36500`; `0` disables expiration).                         |
| `FSPLIT_GROUP_MAX_EVENTS` | `5000` | Maximum number of stored events per group (`0` disables the limit). Once reached, the group becomes read-only while remaining readable until the inactivity TTL expires. |
| `FSPLIT_ANNOUNCEMENT`           | *(unset)*                                         | Optional dismissible operator banner shown at the top of the app.                                                             |
| `FSPLIT_POPULAR_CURRENCIES`     | `USD,EUR,GBP,CHF,JPY,CAD,AUD,PLN,CZK,SEK,NOK,DKK` | Comma-separated list of up to 50 unique 3-letter ISO-4217 currency codes prioritized in the currency picker.                  |
| `FSPLIT_LOG_LEVEL`              | `info`                                            | Structured log level: `debug`, `info`, `warn`, or `error`.                                                                    |
| `FSPLIT_LOG_FORMAT`             | `text`                                            | Structured log format on `stdout`: `text` or `json`.                                                                          |
| `FSPLIT_PRIVACY_URL`            | *(empty)*                                         | Optional external URL to the instance operator's privacy policy (shown in the home footer and app settings when set).         |
| `FSPLIT_IMPRINT_URL`            | *(empty)*                                         | Optional external URL to the instance operator's legal notice / imprint (shown in the home footer and app settings when set). |

### Database Validation Rules

- Setting `FSPLIT_SQLITE_PATH` together with any `FSPLIT_POSTGRES_*` variable fails startup.
- `FSPLIT_POSTGRES_PASSWORD` and `FSPLIT_POSTGRES_PASSWORD_FILE` require `FSPLIT_POSTGRES_DSN`, are mutually exclusive,
  and cannot be combined with a password already embedded in `FSPLIT_POSTGRES_DSN`.
- Database DSNs and password file paths are never written to logs.

### Operator Announcement Formatting

`FSPLIT_ANNOUNCEMENT` is fetched dynamically by clients from `GET /api/v1/meta` (`Cache-Control: no-store`) and never
shown as stale data while offline. It supports a strict, HTML-free inline syntax:

- `**bold**`
- `*italic*`
- `[Link label](https://example.com)` (`http://` and `https://` only; opens in a new tab with `noopener noreferrer`)

Dismissal is tracked by a SHA-256 hash of the text—updating `FSPLIT_ANNOUNCEMENT` automatically displays the new message
to all users.

## Operations

### Healthchecks

- **HTTP endpoint:** `GET /healthz` verifies database connectivity (`SELECT 1`) and returns `200 OK` (`{"status":"ok"}`)
  or `503 Service Unavailable`.
- **Distroless probe:** Because the container image has no shell or `curl`, use `fsplit -healthcheck`. It reads
  `FSPLIT_LISTEN_ADDR`, probes `http://127.0.0.1:<port>/healthz` (or `[::1]`) with a 3-second timeout, bypasses proxy
  environment variables, and exits `0` when healthy.

### Logging

`fsplit` writes structured logs (`log/slog`) exclusively to `stdout`:

- **Quiet default (`info`):** No per-request HTTP access logs—access logging is delegated to your reverse proxy. Logs
  server startup/shutdown, expired-group cleanups (when groups are actually deleted), `WARN` for notable API client
  errors (`400`, `401`, `409`, `413`, `415`) and slow requests (`>= 1s`), and `ERROR` for storage, config, healthcheck,
  or `5xx` failures.
- **Troubleshooting (`debug`):** Logs every HTTP request with route pattern, status, latency, rejection reason, and an
  ephemeral per-process 8-character HMAC `groupTag`. Secrets, raw group IDs, and `Authorization` headers are never
  logged.

### Group Expiration & Cleanup

- Reading a group (`GET`) does **not** reset its inactivity timer; only appending new events (`POST`) updates
  `last_activity_at`.
- Expiration is enforced both immediately upon request and by a background worker that runs on startup and hourly
  thereafter.
- When a previously synced group expires on the server, clients mark it as read-only (`expired`) and refuse to silently
  recreate ("zombie") it.

### Backups & Restore

Although devices cache their opened groups locally in IndexedDB, the server database is the shared sync buffer and
should be backed up regularly.

- **SQLite (WAL mode):** Do **not** copy the `.db` file with `cp` while `fsplit` is running. Either take a safe online
  backup using the SQLite CLI:
  ```bash
  sqlite3 /path/to/fsplit.db ".backup '/path/to/backup/fsplit-$(date +%F).db'"
  ```
  or stop the container first and back up `fsplit.db` together with any `-wal`/`-shm` files.
- **PostgreSQL:** Use standard `pg_dump` / `pg_restore`:
  ```bash
  docker compose exec -T postgres pg_dump -U fsplit -Fc fsplit > fsplit-$(date +%F).dump
  ```

### Scaling & Upgrades

- **SQLite** supports a single `fsplit` instance only.
- **PostgreSQL** supports running multiple stateless `fsplit` replicas behind Traefik. Database tables and indexes are
  created idempotently on startup (`CREATE TABLE IF NOT EXISTS`).
- Simply pull the new image and recreate the container (`docker compose pull && docker compose up -d`). Connected PWA
  clients pick up frontend updates automatically in the background.

## Local Development

### Prerequisites

- **Go** (version defined in `go.mod`)
- **Node.js & npm** (see `web/package.json`)
- **Docker** *(optional, for local PostgreSQL tests, WebKit E2E tests, and container builds)*

### First-Time Setup

Install frontend dependencies, Playwright's Chromium browser, and Git hooks (Lefthook):

```bash
make setup
```

### Project Layout

```text
cmd/fsplit/          # Entrypoint, CLI flags (-healthcheck), HTTP server & shutdown
internal/
  config/            # Environment variable parsing & fail-fast validation
  server/            # HTTP router, API, security headers, logging, SPA handler
  store/             # Store interface, SQLite & PostgreSQL backends, TTL cleanup worker
web/
  embed.go           # Embeds web/dist into the Go binary (//go:embed all:dist)
  src/
    crypto/          # HKDF-SHA-256 key derivation & AES-256-GCM envelope crypto
    domain/          # Event reducer, split math & minimal debt settlement
    storage/         # IndexedDB persistence & local outbox
    sync/            # API client & sync engine
    screens/         # Home, Group, and error views
    components/      # Shared UI, bottom sheets & modals
    i18n/            # Translations (en, de)
  e2e/               # Playwright end-to-end tests
scripts/
  dev-postgres.sh    # Ephemeral local PostgreSQL helper (least-privilege setup)
```

### Daily Development Loop

Run the backend and Vite dev server in two terminals:

```bash
# Terminal 1: Go API server on :8080 (uses ./data/fsplit.db by default)
make dev-api

# Terminal 2: Vite frontend with HMR (proxies /api and /healthz to 127.0.0.1:8080)
make dev-web
```

> [!NOTE]
> The PWA Service Worker is intentionally disabled during `make dev-web` (`devOptions.enabled: false` in
`web/vite.config.ts`). To test PWA behavior, offline caching, or the embedded single-binary build, run `make build` and
> start `./build/fsplit`.

### Testing & Code Quality

External contributions and dependency updates are submitted as pull requests. PR-CI runs lint, Go, web, and
Chromium tests; PostgreSQL and WebKit are additionally checked by the manual release-candidate workflow.
See [`docs/ci.md`](docs/ci.md) for the full contribution, staging, release, and dependency-maintenance process.

| Command                 | Description                                                                                                                                                           |
|:------------------------|:----------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `make build`            | Builds `web/dist` and compiles the single binary to `./build/fsplit`.                                                                                                 |
| `make format`           | Formats Go (`gofmt`) and frontend files, including auto-fixable lint rules.                                                                                           |
| `make lint`             | Runs `gofmt` check, `go vet`, frontend format/lint checks, and TypeScript `typecheck`.                                                                                |
| `make test-go`          | Runs Go tests with `-race` (skips PostgreSQL integration tests unless `FSPLIT_TEST_POSTGRES_DSN` is set).                                                             |
| `make test-go-postgres` | Runs the PostgreSQL tests with `-race` against an ephemeral container (or an existing DSN).                                                                           |
| `make test-web`         | Runs Vitest unit and component tests.                                                                                                                                 |
| `make test-e2e`         | Builds `./build/fsplit` and runs the Playwright E2E test suite in Chromium.                                                                                           |
| `make test-e2e-webkit`  | Builds a static Linux binary and runs the Playwright E2E test suite in WebKit inside an ephemeral Playwright container (or natively via `FSPLIT_E2E_WEBKIT_NATIVE=1`). |
| `make test`             | Runs the default test suites (`test-go`, `test-web`, `test-e2e`). Run `make test-go-postgres` and `make test-e2e-webkit` separately to verify PostgreSQL and WebKit.  |
| `make clean`            | Removes `build/`, `web/dist/*`, and Playwright test artifacts.                                                                                                        |

### Developing & Testing with Local PostgreSQL

To run the PostgreSQL store contract and schema hardening tests in one step with automatic container cleanup:

```bash
# Starts an ephemeral postgres:18-alpine container (default port 15432), runs tests with -race, and removes it
make test-go-postgres

# Or run against an already running PostgreSQL database without Docker
FSPLIT_TEST_POSTGRES_DSN="postgres://fsplit:fsplit-dev-pw@127.0.0.1:5432/fsplit?sslmode=disable" make test-go-postgres
```

When starting an ephemeral container, `make test-go-postgres` delegates to `scripts/dev-postgres.sh` using an isolated
container name (`fsplit-pg-test-<pid>`) and default host port `15432`, so it does not interfere with a running
`fsplit-pg-dev` container on port `5432`. You can override defaults via `PG_PORT`, `POSTGRES_IMAGE`,
`FSPLIT_PG_CONTAINER`, `FSPLIT_PG_DB`, `FSPLIT_PG_USER`, `FSPLIT_PG_SCHEMA`, and `FSPLIT_PG_PASSWORD`.

For interactive API server development, manage the container manually with `scripts/dev-postgres.sh` (unprivileged
`fsplit` role confined to its own schema on `127.0.0.1:5432`):

```bash
# Start local PostgreSQL
./scripts/dev-postgres.sh up

# Run the API server against local PostgreSQL
FSPLIT_POSTGRES_DSN="postgres://fsplit@127.0.0.1:5432/fsplit?sslmode=disable" \
FSPLIT_POSTGRES_PASSWORD="fsplit-dev-pw" \
make dev-api

# Stop and remove the container when done
./scripts/dev-postgres.sh down
```

### Building the Container Locally

```bash
docker build -t fsplit:local .
docker run --rm -p 127.0.0.1:8080:8080 fsplit:local
```

## License

MIT — see [`LICENSE`](LICENSE).

Frontend third-party notices (`THIRD_PARTY_NOTICES.txt`) are viewable offline directly in the app under *App settings → About fsplit → Open-source licenses*.