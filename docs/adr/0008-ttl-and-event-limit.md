# 0008: Group retention uses inactivity TTL and an optional event limit

- Status: Accepted
- Date: 2026-12-30

## Context

An open instance must prevent unlimited data growth and stale groups from
remaining indefinitely.

## Decision

The server expires groups after a configurable write inactivity period. It also
supports a configurable maximum number of events per group.

Reading does not reset inactivity. Reaching the event limit makes the group
read-only while the server copy remains within the TTL.

## Alternatives considered

- **No retention limit:** preserves data indefinitely but allows unbounded
  storage growth.
- **Hard server deletion at the event limit:** makes a group's contents
  disappear immediately rather than remain readable.
- **Per-device delete-all:** cannot be coordinated cryptographically and
  conflicts with equal-trust group semantics.

## Consequences

- Operators can control retention and storage growth.
- Clients must distinguish expired and read-only states.
- Offline writes can become unconfirmed after server expiry.
- TTL and event-limit values are exposed to clients as instance metadata.
