# 0004: IndexedDB and an offline outbox are the primary local data path

- Status: Accepted
- Date: 2026-12-30

## Context

The app must support unreliable mobile networks and offline editing. It should
show useful state immediately instead of waiting for network responses.

## Decision

The browser stores groups, confirmed events, projections, and unsent events in
IndexedDB. A local outbox retains writes until the server confirms them.

Local writes update the UI before synchronization and remain available after a
network failure. The sync engine coordinates pull and push work around that local
state.

## Alternatives considered

- **localStorage:** is insufficient for structured event and outbox persistence.
- **Network-first state:** blocks common actions and loses local changes during
  outages.
- **Cross-device account synchronization:** introduces identity and account
  infrastructure outside the current product scope.

## Consequences

- IndexedDB is a durable source for the local user experience.
- Clearing browser storage can lose local-only or unsynchronized state.
- The sync engine must handle corruption, retries, and lifecycle transitions.
- Link export and import remain necessary for explicit device transfer.
