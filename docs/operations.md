# Deployment and operations

This is the canonical reference for self-hosting fsplit. Start with
[Getting started](getting-started.md) for the smallest setup.

## Production requirements

- HTTPS is required outside localhost.
- The reverse proxy must not rewrite application security headers.
- API routes should be rate-limited and size-limited.
- Authorization headers must not be written to access logs.
- The data directory or database must be backed up regularly.

## SQLite deployment

SQLite is the default and is appropriate for one application instance:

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

For a bind mount, ensure the container user can write to the directory:

```bash
mkdir -p ./data
sudo chown 65532:65532 ./data
```

Do not run multiple replicas with SQLite. SQLite is not a shared database
backend.

## PostgreSQL deployment

PostgreSQL supports stateless application replicas. The application schema is
initialized idempotently at startup.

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
      test: ["CMD-SHELL", "pg_isready -U fsplit -d fsplit"]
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

Use TLS and `sslmode=verify-full` or `sslmode=require` for PostgreSQL connections
outside an isolated private network.

## Reverse proxy

The proxy should expose the app as a separate HTTPS origin and route both:

- `/api` and `/healthz` to the backend; and
- all remaining requests to fsplit's embedded SPA.

Example Traefik labels:

```yaml
labels:
  - "traefik.enable=true"
  - "traefik.http.services.fsplit.loadbalancer.server.port=8080"
  - "traefik.http.routers.fsplit.rule=Host(`fsplit.example.com`)"
  - "traefik.http.routers.fsplit.entrypoints=websecure"
  - "traefik.http.routers.fsplit.tls.certresolver=letsencrypt"
```

Recommended API middleware:

- 20 requests per second average and 40 burst requests, adjusted to public load;
- a maximum request body of 256 KiB, above the application's 128 KiB limit;
- HSTS on HTTPS responses.

Do not override:

- `Content-Security-Policy`;
- `X-Content-Type-Options`;
- `X-Frame-Options`;
- `Referrer-Policy`;
- `no-store` on API and health responses;
- `no-cache` for `index.html`, `sw.js`, and `manifest.webmanifest`; or
- immutable cache behavior for hashed assets.

Changing cache headers for the service worker or index page can prevent silent
PWA updates.

## Legal pages

Public instances can set:

- `FSPLIT_PRIVACY_URL`
- `FSPLIT_LEGAL_URL`

Host external legal pages on a separate origin or subdomain. They must not use
the PWA origin as an unnecessary navigation fallback.

## Configuration

All runtime settings are environment variables. Invalid configuration fails
startup before the server begins listening.

| Variable | Default | Description |
| --- | --- | --- |
| `FSPLIT_LISTEN_ADDR` | `:8080` | HTTP listen address |
| `FSPLIT_SQLITE_PATH` | `./data/fsplit.db` | SQLite database path |
| `FSPLIT_POSTGRES_DSN` | unset | PostgreSQL URI or libpq-style DSN |
| `FSPLIT_POSTGRES_PASSWORD` | unset | PostgreSQL password; cannot be combined with the DSN password or password file |
| `FSPLIT_POSTGRES_PASSWORD_FILE` | unset | File containing the PostgreSQL password |
| `FSPLIT_GROUP_TTL_DAYS` | `365` | Write inactivity before deletion; `0` disables expiry |
| `FSPLIT_GROUP_MAX_EVENTS` | `5000` | Maximum events per group; `0` disables the limit |
| `FSPLIT_ANNOUNCEMENT` | unset | Optional operator announcement |
| `FSPLIT_POPULAR_CURRENCIES` | `USD,EUR,GBP,CHF,JPY,CAD,AUD,PLN,CZK,SEK,NOK,DKK` | Up to 50 unique currency codes |
| `FSPLIT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |
| `FSPLIT_LOG_FORMAT` | `text` | `text` or `json` |
| `FSPLIT_PRIVACY_URL` | unset | Privacy policy URL |
| `FSPLIT_LEGAL_URL` | unset | Legal notice URL |

Configuration rules:

- SQLite and PostgreSQL settings are mutually exclusive.
- Setting a PostgreSQL password variable requires `FSPLIT_POSTGRES_DSN`.
- `FSPLIT_POSTGRES_PASSWORD` and `FSPLIT_POSTGRES_PASSWORD_FILE` are mutually
  exclusive.
- A password cannot be supplied both in the DSN and through another variable.
- Password file paths are stripped of trailing newline characters only.
- DSNs and password values are never written to logs.

The live metadata endpoint reports effective TTL and event-limit values.

## Operator announcements

The announcement is fetched by the PWA at runtime. It supports only:

```text
**bold**
*italic*
[Link label](https://example.com)
```

HTTP and HTTPS links are allowed. All other text is rendered literally.
Changing the announcement text produces a new announcement ID and can make the
banner appear again.

## Healthchecks

The HTTP health endpoint checks database connectivity:

```http
GET /healthz
```

- `200 {"status":"ok"}` when storage is reachable;
- `503` when storage is unavailable.

The distroless image has no shell or `curl`. Use the built-in probe:

```bash
fsplit -healthcheck
```

Docker can use the image's `HEALTHCHECK`, which probes loopback with a three-second
timeout.

## Logging

The application writes structured logs to stdout.

- `info`: startup, shutdown, and real cleanup events;
- `warn`: unusual client errors, slow requests, and storage warnings;
- `error`: startup failures, storage failures, and unexpected HTTP failures;
- `debug`: request route patterns and safe correlation tags.

At default `info` level, individual HTTP access logs are intentionally omitted.
Delegate access logging to the reverse proxy.

Never log:

- authorization headers;
- access tokens;
- raw group IDs;
- event payloads;
- PostgreSQL DSNs or passwords;
- client IP addresses or user-agent values.

See [Security model](security.md) for privacy boundaries.

## Backups and restore

### SQLite

Do not copy a running SQLite database file with `cp`.

Use the SQLite CLI backup API:

```bash
sqlite3 /path/to/fsplit.db \
  ".backup '/path/to/backup/fsplit-$(date +%F).db'"
```

Alternatively, stop the instance and back up the database with any WAL and SHM
files.

### PostgreSQL

```bash
docker compose exec -T postgres \
  pg_dump -U fsplit -Fc fsplit > fsplit-$(date +%F).dump
```

Restore using the corresponding PostgreSQL restore tooling and verify
application health after the restore.

### Coordinated restore

A restore changes the authoritative event history. Pause application traffic
to every instance before switching databases, allow in-flight requests and
transactions to finish, and prevent any instance from writing to the old
database after the switch. All instances must use the same restored database
before traffic resumes; health checks alone do not prove that they share the
same history.

For SQLite, stop the application before restoring or replacing the database
file. An open SQLite file must not be replaced. Restart the application against
the restored file before allowing traffic.

For PostgreSQL, the application reads `FSPLIT_POSTGRES_DSN` at startup and has
no runtime DSN reload operation. A controlled switch behind a stable endpoint
must also invalidate connections to the old database so the connection pools
reconnect to the restored one. A disposable local test with two application
instances and a switchable TCP endpoint verified this behavior without
restarting either process. Still verify the actual proxy and deployment before
relying on a live switch. If it cannot be demonstrated, keep traffic paused and
restart every application instance against the restored database.

After the switch, verify database identity and history consistency across all
instances before resuming writes. On a client's next sync, a detected history
mismatch discards that group's unsynced outbox and rebuilds its confirmed
history. If the client's known history still matches, the mismatch is
undetectable and normal pull-then-push behavior applies. Do not promise
zero-downtime restoration.

## Scaling and upgrades

- SQLite: run one application instance.
- PostgreSQL: run multiple application replicas only with shared PostgreSQL
  storage.
- Pull and recreate containers for upgrades.
- PWA clients receive frontend updates independently in the background.
- Test a release candidate against staging before production promotion.

## Container image

The runtime image is distroless and runs as UID/GID `65532:65532`.

Pin by digest for the strongest deployment reproducibility:

```bash
docker compose pull
docker compose up -d
```

Use immutable image digests in staging Compose files and inspect the manifest
before promotion.
