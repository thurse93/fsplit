# 0006: The Go binary embeds the complete PWA

- Status: Accepted
- Date: 2026-12-30

## Context

Self-hosted users should be able to deploy fsplit without maintaining separate
frontend and backend release artifacts.

## Decision

The Go server embeds the built PWA and serves it from the same origin and
binary. Container images add only the runtime binary and filesystem layout.

The PWA communicates only with the same origin unless an external operator link
is intentionally opened.

## Alternatives considered

- **Separate frontend and backend services:** provides independent deployment,
  but adds origin, proxy, and release coordination complexity.
- **CDN-hosted frontend:** improves static delivery but creates cross-origin
  trust and availability considerations.
- **Frontend-only deployment:** can reduce code, but cannot provide the
  blind synchronization server.

## Consequences

- Releases can ship as one Go binary or container.
- API and PWA versions are deployed together.
- CORS is unnecessary for normal operation.
- Reverse proxies must preserve SPA and PWA cache behavior.
