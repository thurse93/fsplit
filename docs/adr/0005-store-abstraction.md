# 0005: SQLite and PostgreSQL implement one store contract

- Status: Accepted
- Date: 2026-12-30

## Context

Operators need a simple default database and the option to scale or integrate
with an existing PostgreSQL deployment.

## Decision

The server uses one persistence contract with SQLite and PostgreSQL
implementations. The HTTP and domain-adjacent layers do not select
database-specific behavior.

Both implementations must preserve:

- atomic group creation;
- idempotent event append;
- monotonic sequences;
- TTL enforcement;
- event limits; and
- uniform not-found and conflict behavior.

## Alternatives considered

- **SQLite-only:** simplifies deployment but limits horizontal scaling.
- **PostgreSQL-only:** provides scale but creates a heavy default requirement.
- **No backend abstraction:** exposes database behavior inconsistently in HTTP
  handlers and increases migration risk.

## Consequences

- SQLite remains the default and easiest backup target.
- PostgreSQL is available for replicas and shared infrastructure.
- Contract tests must cover both implementations.
- Backend-specific SQL remains isolated from HTTP code.
