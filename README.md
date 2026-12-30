# fsplit

fsplit is a privacy-first, local-first bill-splitting app for groups of friends,
travel partners, and other people sharing expenses. It requires no user accounts
and keeps group contents end-to-end encrypted.

Create a group, share the group link, and split expenses or settlements. The app
works offline, stores the latest state on the current device, and synchronizes
encrypted events when a connection is available.

## Highlights

- **No accounts:** no sign-up, password, email address, or central identity
- **Link-based access:** a group link contains the secret used for decryption
- **Blind server:** the server stores encrypted event envelopes, not readable
  group data
- **Local-first PWA:** offline editing with IndexedDB and an automatic sync outbox
- **Flexible splits:** equal shares, exact amounts, and share-based splits
- **Minimal settlements:** deterministic debt simplification
- **Single-process deployment:** the Go server embeds the complete web app
- **SQLite or PostgreSQL:** SQLite for simple installations, PostgreSQL for
  scaled deployments

## Quick start

The smallest Docker setup uses SQLite:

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

```bash
docker compose up -d
```

Open `http://localhost:8080`. Use HTTPS in production because WebCrypto and
service workers require secure contexts except for local development.

Pin an immutable release tag or manifest digest instead of `latest` for
production deployments. See [Deployment and operations](docs/operations.md).

## Run a source build

Prerequisites are Go 1.27 or newer and Node.js 26 or newer.

```bash
make setup
make build
FSPLIT_LISTEN_ADDR=127.0.0.1:8080 ./build/fsplit
```

For the development server, run the API and web app in separate terminals:

```bash
make dev-api
make dev-web
```

See [Development](docs/development.md) for prerequisites, test commands,
PostgreSQL setup, and project layout.

## Documentation

| Audience | Start here |
| --- | --- |
| New users and evaluators | [Getting started](docs/getting-started.md) |
| Contributors | [Development](docs/development.md) |
| Instance operators | [Deployment and operations](docs/operations.md) |
| Maintainers | [Architecture](docs/architecture.md), [architecture decisions](docs/adr/README.md), [CI and releases](docs/ci-and-releases.md) |

The detailed documentation also covers:

- [Security model](docs/security.md)
- [Data model and synchronization](docs/data-model-and-sync.md)
- [HTTP API](docs/api.md)
- [UI principles](docs/ui.md)
- [Configuration](docs/operations.md#configuration)
- [Roadmap](docs/roadmap.md)

## Important limitations

- Losing the group link can make the group unrecoverable.
- Anyone with the link has full read and write access.
- The server does not retain a searchable copy of group names or expenses.
- Groups may expire or become read-only after the configured event limit.
- Devices keep group lists locally; there is no account-based cross-device sync.

These trade-offs are intentional and are explained in
[Security model](docs/security.md) and
[Architecture decision records](docs/adr/README.md).

## Contributing

External changes are submitted through pull requests. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before making changes.

For security reports, follow [SECURITY.md](SECURITY.md). Please do not include
secrets or unpublished group links in reports.

## License

MIT. See [LICENSE](LICENSE).
