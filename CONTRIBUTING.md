# Contributing

Thanks for contributing to fsplit.

## Before changing code

1. Read [Architecture](docs/architecture.md).
2. Read the relevant normative document:
   [Security](docs/security.md),
   [Data model and synchronization](docs/data-model-and-sync.md),
   [HTTP API](docs/api.md), or
   [UI principles](docs/ui.md).
3. Keep changes focused and preserve existing behavior unless the change is
   intentional and reviewed.

For a design that is expensive or disruptive to reverse, add or update an
[architecture decision record](docs/adr/README.md).

## Development setup

Install dependencies and local Git hooks:

```bash
make setup
```

Run the API and PWA separately:

```bash
make dev-api
make dev-web
```

See [Development](docs/development.md) for layout, test layers, and PostgreSQL.

## Pull requests

- Start from the latest default branch.
- Keep one concern per pull request.
- Add the smallest tests that exercise changed behavior.
- Update canonical documentation for behavior or operational changes.
- Do not repeat implementation details already covered by tests or source code.
- Do not include credentials, real group links, or private group data.

Every pull request runs formatting, Go vet, frontend lint, TypeScript checks,
Go tests, Vitest tests, and Chromium end-to-end tests. PostgreSQL and WebKit
tests run in the release-candidate workflow.

## Validation

Run the smallest relevant suite while developing:

```bash
make lint
make test-go
make test-web
make test-e2e
```

For backend storage changes, also run:

```bash
make test-go-postgres
```

For browser compatibility changes, also run:

```bash
make test-e2e-webkit
```

## Documentation changes

Documentation is English and organized by stable audience and scope:

- README: short product and quick-start overview;
- `docs/getting-started.md`: onboarding;
- `docs/operations.md`: deployment and configuration;
- `docs/development.md`: source and test workflow;
- normative technical documents: stable behavior and contracts;
- ADRs: durable architectural decisions.

Use Mermaid only for critical system, trust, or state flows. Do not add diagrams
that merely repeat source structure.
