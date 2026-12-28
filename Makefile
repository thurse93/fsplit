.PHONY: setup hooks build-web build licenses dev-api dev-web format lint test-go test-web test-e2e test clean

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

test-web:
	npm --prefix web run test

test-e2e: build
	npm --prefix web run test:e2e

test: test-go test-web test-e2e

clean:
	rm -rf build web/dist/* web/playwright-report web/test-results
	touch web/dist/.gitkeep