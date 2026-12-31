.PHONY: setup hooks build-web build licenses dev-api dev-web format lint test-go test-go-postgres test-web test-e2e test-e2e-webkit test clean

setup:
	npm --prefix web install
	npx --prefix web playwright install chromium
	$(MAKE) hooks

hooks:
	./web/node_modules/.bin/lefthook install

build-web:
	npm --prefix web run build

build: build-web
	mkdir -p build
	go build -o build/fsplit ./cmd/fsplit

licenses:
	./scripts/collect-go-licenses.sh build/THIRD_PARTY_NOTICES_GO.txt

dev-api:
	go run ./cmd/fsplit

dev-web:
	npm --prefix web run dev

format:
	gofmt -w cmd internal web/embed.go
	npm --prefix web run format
	npm --prefix web run lint:fix

lint:
	@unformatted=$$(gofmt -l cmd internal web/embed.go); \
	if [ -n "$$unformatted" ]; then \
		echo "Unformatted Go files:"; echo "$$unformatted"; exit 1; \
	fi
	go vet ./cmd/... ./internal/... ./web
	npm --prefix web run format:check
	npm --prefix web run lint
	npm --prefix web run typecheck

test-go:
	go test -race ./cmd/... ./internal/... ./web

test-go-postgres:
	@set -eu; \
	if [ -n "$$(printf '%s' "$${FSPLIT_TEST_POSTGRES_DSN:-}" | tr -d '[:space:]')" ]; then \
		echo "Running PostgreSQL store tests against provided FSPLIT_TEST_POSTGRES_DSN..."; \
		go test -race -count=1 -v -run '^TestPostgres' ./internal/store; \
		exit 0; \
	fi; \
	if ! command -v docker >/dev/null 2>&1; then \
		echo "Error: docker is required when FSPLIT_TEST_POSTGRES_DSN is not set." >&2; \
		echo "Install/start Docker or set FSPLIT_TEST_POSTGRES_DSN." >&2; \
		exit 1; \
	fi; \
	container="$${FSPLIT_PG_CONTAINER:-fsplit-pg-test-$$$$}"; \
	port="$${PG_PORT:-15432}"; \
	db="$${FSPLIT_PG_DB:-fsplit}"; \
	user="$${FSPLIT_PG_USER:-fsplit}"; \
	pw="$${FSPLIT_PG_PASSWORD:-fsplit-dev-pw}"; \
	cleanup() { \
		rc=$$?; \
		trap - EXIT INT TERM; \
		FSPLIT_PG_CONTAINER="$$container" ./scripts/dev-postgres.sh down >/dev/null 2>&1 || true; \
		exit "$$rc"; \
	}; \
	trap cleanup EXIT; \
	trap 'exit 130' INT; \
	trap 'exit 143' TERM; \
	echo "Starting ephemeral PostgreSQL container '$$container' on 127.0.0.1:$$port..."; \
	FSPLIT_PG_CONTAINER="$$container" \
	PG_PORT="$$port" \
	FSPLIT_PG_DB="$$db" \
	FSPLIT_PG_USER="$$user" \
	FSPLIT_PG_PASSWORD="$$pw" \
	./scripts/dev-postgres.sh up >/dev/null; \
	echo "Running PostgreSQL store tests..."; \
	FSPLIT_TEST_POSTGRES_DSN="postgres://$${user}:$${pw}@127.0.0.1:$${port}/$${db}?sslmode=disable" \
		go test -race -count=1 -v -run '^TestPostgres' ./internal/store

test-web:
	npm --prefix web run test

test-e2e: build
	npm --prefix web run test:e2e -- --project=chromium

test-e2e-webkit: build-web
	@set -eu; \
	if [ "$${FSPLIT_E2E_WEBKIT_NATIVE:-0}" = "1" ]; then \
		mkdir -p build; \
		go build -o build/fsplit ./cmd/fsplit; \
		npm --prefix web run test:e2e -- --project=webkit; \
		exit 0; \
	fi; \
	if ! command -v docker >/dev/null 2>&1; then \
		echo "Error: docker is required for WebKit E2E tests (or set FSPLIT_E2E_WEBKIT_NATIVE=1)." >&2; \
		exit 1; \
	fi; \
	pw_version=$$(node --input-type=module -e "import { readFileSync } from 'node:fs'; console.log(JSON.parse(readFileSync('web/node_modules/@playwright/test/package.json', 'utf8')).version)"); \
	image="$${FSPLIT_PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v$${pw_version}-noble}"; \
	mkdir -p build; \
	CGO_ENABLED=0 GOOS=linux go build -o build/fsplit-linux ./cmd/fsplit; \
	set -- --rm --init --ipc=host; \
	if ! docker --version 2>&1 | grep -qi podman && ! docker info 2>/dev/null | grep -Eiq 'rootless: true|name=rootless'; then \
		set -- "$$@" --user "$$(id -u):$$(id -g)"; \
	fi; \
	echo "Running WebKit E2E tests in $$image..."; \
	docker run "$$@" \
		-e CI \
		-e HOME=/tmp \
		-e XDG_CACHE_HOME=/tmp/.cache \
		-e XDG_CONFIG_HOME=/tmp/.config \
		-e FSPLIT_E2E_BINARY=../build/fsplit-linux \
		-v "$$(pwd):/work" \
		-w /work/web \
		"$$image" \
		./node_modules/.bin/playwright test --project=webkit

test: test-go test-web test-e2e

clean:
	rm -rf build web/dist/* web/playwright-report web/test-results
	touch web/dist/.gitkeep