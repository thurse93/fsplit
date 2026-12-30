# Architecture decision records

Architecture decision records (ADRs) capture decisions that are expensive,
cross-cutting, or disruptive to reverse. They complement the descriptive
architecture rather than repeat it.

ADRs in this directory document the project as it exists now. They are
retrospective where the original discussion is no longer available; they do
not claim that an implementation detail was debated at a specific historical
point.

## Index

| ID | Decision | Status |
| --- | --- | --- |
| [0001](0001-link-is-password.md) | The group link is the accountless access and encryption credential | Accepted |
| [0002](0002-blind-server.md) | The server stores only encrypted event envelopes | Accepted |
| [0003](0003-append-only-events.md) | Synchronization uses append-only events with server sequencing | Accepted |
| [0004](0004-local-first-outbox.md) | IndexedDB and an offline outbox are the primary local data path | Accepted |
| [0005](0005-store-abstraction.md) | SQLite and PostgreSQL share one store contract | Accepted |
| [0006](0006-single-binary-pwa.md) | The Go binary embeds the complete PWA | Accepted |
| [0007](0007-pull-based-sync.md) | Synchronization is pull/push based, not a real-time protocol | Accepted |
| [0008](0008-ttl-and-event-limit.md) | Group retention uses TTL and an optional event limit | Accepted |

## When to add an ADR

Add an ADR when a change would affect at least one of:

- trust boundaries;
- link or event compatibility;
- persistent storage;
- synchronization conflict behavior;
- supported databases or deployment shape;
- offline guarantees;
- supported platforms;
- security headers or protocol versions; or
- major feature exclusions.

Do not add an ADR for temporary implementation choices or bugs.

## Statuses

- **Proposed:** a decision under review.
- **Accepted:** the current project decision.
- **Superseded:** replaced by a newer ADR.
- **Rejected:** evaluated and intentionally not adopted.
