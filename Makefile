.PHONY: setup hooks build-web build licenses dev-api dev-web format lint test-go test-go-postgres test-web test-e2e test clean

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
	npm --prefix web run test:e2e

test: test-go test-web test-e2e

clean:
	rm -rf build web/dist/* web/playwright-report web/test-results
	touch web/dist/.gitkeep