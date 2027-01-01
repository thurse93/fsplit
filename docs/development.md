# Development

This guide describes the local development workflow for fsplit.

## Prerequisites

- Go version declared in `go.mod`
- Node.js and npm declared for `web/package.json`
- Docker for optional PostgreSQL and WebKit tests

The project uses Go for the server and TypeScript/Preact for the PWA.

## First setup

Install frontend dependencies, the Chromium browser, and Git hooks:

```bash
make setup
```

The setup also installs Lefthook hooks for formatting and static checks.

## Project layout

```text
cmd/fsplit/          Server entry point and CLI
internal/config/     Environment parsing and startup validation
internal/server/     HTTP routes, middleware, and SPA serving
internal/store/      Store contract and SQLite/PostgreSQL implementations
web/src/crypto/      Group key derivation and event encryption
web/src/domain/      Domain event projection and arithmetic
web/src/storage/     IndexedDB persistence
web/src/sync/        API client and synchronization lifecycle
web/src/screens/     Home and group screens
web/src/components/  Shared UI and sheets
web/src/i18n/        English and German translations
web/e2e/             Playwright end-to-end tests
scripts/             PostgreSQL and release helpers
docs/                Project documentation
.github/workflows/   Pull request and release workflows
```

## Daily development

Run the API and PWA in separate terminals:

```bash
# Terminal 1
make dev-api

# Terminal 2
make dev-web
```

The Vite development server proxies API and health routes to the Go server.
The PWA service worker is disabled for development.

To test the embedded build and PWA behavior:

```bash
make build
./build/fsplit
```

## Test layers

| Layer | Purpose |
| --- | --- |
| Go unit and API tests | Store behavior, HTTP contract, configuration, logging, and cleanup |
| Vitest | Cryptography, domain arithmetic, reducer, storage, sync, and parsers |
| Playwright Chromium | Critical browser journeys against the built binary |
| Playwright WebKit | Safari-oriented browser behavior |
| PostgreSQL contract tests | PostgreSQL schema and store parity |

The test suite is intentionally layered. Browser tests should cover critical
journeys rather than duplicate domain arithmetic or parser unit tests.
The Chromium CI suite includes an integrated two-client history-rebuild journey.
It rewinds the isolated E2E SQLite fixture in one transaction; it does not
replace a database file or prove PostgreSQL failover, backup restoration, or
deployment coordination. Those operational paths need a separate controlled
restore exercise.

## Commands

| Command | Result |
| --- | --- |
| `make build` | Build the PWA and compile the Go binary |
| `make format` | Format Go and frontend files |
| `make lint` | Check formatting, lint, vet, and TypeScript types |
| `make test-go` | Run Go tests with race detection |
| `make test-web` | Run Vitest unit tests |
| `make test-e2e` | Build and run Chromium E2E tests |
| `make test-go-postgres` | Run PostgreSQL contract tests |
| `make test-e2e-webkit` | Run WebKit E2E tests |
| `make test` | Run default Go, web, and Chromium suites |
| `make clean` | Remove build and test output |

`make test` does not include the optional PostgreSQL or WebKit suites.

## PostgreSQL development

Start an isolated local PostgreSQL instance:

```bash
./scripts/dev-postgres.sh up
```

Run the API against it:

```bash
FSPLIT_POSTGRES_DSN="postgres://fsplit@127.0.0.1:5432/fsplit?sslmode=disable" \
FSPLIT_POSTGRES_PASSWORD="fsplit-dev-pw" \
make dev-api
```

Stop the container:

```bash
./scripts/dev-postgres.sh down
```

The script supports container, port, database, role, schema, and password
overrides. It creates an unprivileged application role in an isolated schema.

Run PostgreSQL tests with an ephemeral container:

```bash
make test-go-postgres
```

Or provide a running test DSN:

```bash
FSPLIT_TEST_POSTGRES_DSN="postgres://fsplit:fsplit-dev-pw@127.0.0.1:5432/fsplit?sslmode=disable" \
make test-go-postgres
```

## Contribution loop

1. Start from the latest default branch.
2. Keep the change focused.
3. Add or update tests at the lowest useful layer.
4. Run `make lint` and the relevant test commands.
5. Update documentation when behavior or operations change.
6. Open a pull request.

See [CONTRIBUTING.md](../CONTRIBUTING.md) and
[CI and releases](ci-and-releases.md).
