# 0003: Synchronization uses append-only events and server sequencing

- Status: Accepted
- Date: 2026-12-30

## Context

fsplit must merge independent offline writes without a central real-time
session or reliable device clocks.

## Decision

All domain changes are represented as encrypted append-only events. The server
assigns strict monotonic sequences and reports accepted event IDs.

Confirmed events are projected in sequence order. Updates replace complete
entries, and the server-accepted sequence is the conflict winner for the same
entry. Event IDs make retries idempotent.

## Alternatives considered

- **Device clock ordering:** is simple but unreliable under clock changes.
- **CRDT state merging:** can merge some fields without central sequencing,
  but adds implementation and compatibility complexity.
- **Direct mutable group state:** loses offline history and retry idempotency.
- **Full visible edit history:** is useful for collaboration but exceeds the
  product's required scope.

## Consequences

- Independent writes can be merged deterministically.
- The server, not the client clock, establishes conflict order.
- Entry updates must replace complete domain state.
- The server remains a synchronization buffer rather than a domain engine.

The contract is described in
[Data model and synchronization](../data-model-and-sync.md).
