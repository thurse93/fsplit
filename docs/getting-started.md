# Getting started

This guide helps evaluate fsplit locally or deploy a trial instance. For
production hardening, continue with [Deployment and operations](operations.md).

## Try fsplit with Docker

Create `compose.yml`:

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

Start and open the app:

```bash
docker compose up -d
```

Open `http://localhost:8080`.

> For bind-mounted data directories, make the directory writable by the
> container user `65532:65532`.

## Try fsplit without Docker

Build the embedded frontend and Go binary:

```bash
make build
FSPLIT_LISTEN_ADDR=127.0.0.1:8080 ./build/fsplit
```

The default SQLite database is `./data/fsplit.db`.

## First group

1. Create a group and set a name and currency.
2. Add at least one other participant.
3. Share the generated group link or QR code.
4. Add expenses or settlements.
5. Wait for synchronization, or continue offline; the outbox will retry.

Anyone with a group link can read and change that group. The link is the secret
and is not stored by the server. Losing the link can make the group
unrecoverable.

## Development mode

```bash
make setup
make dev-api
```

In a second terminal:

```bash
make dev-web
```

The Vite server runs on its own port and proxies API routes to Go. The PWA
service worker is disabled in development mode.

For the source layout and test commands, see [Development](development.md).
