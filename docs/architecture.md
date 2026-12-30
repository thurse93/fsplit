# Architecture

This document describes the stable system shape of fsplit. It intentionally
omits implementation details that can be recovered from code and names the
supporting references instead.

## Goals

- Work offline and recover from unreliable networks.
- Keep group contents private from the server and from network infrastructure.
- Use one server process and one persistence abstraction.
- Preserve older groups across app upgrades.
- Avoid account infrastructure and real-time presence infrastructure.

The implementation may evolve, but changes to these goals require an
[architecture decision record](adr/README.md).

## System overview

```mermaid
flowchart LR
    PWA["Local-first PWA<br/>Preact + TypeScript"]
    GO["Go HTTP server"]
    SQLITE[("SQLite")]
    PG[("PostgreSQL")]

    PWA <-->|"Encrypted event envelopes"| GO
    GO --> SQLITE
    GO -. optional .-> PG
```

The browser owns decryption, domain projection, local persistence, and user
interaction. The server owns HTTP delivery, storage coordination, TTL cleanup,
and configuration. It does not receive readable group contents.

## Trust boundaries

```mermaid
flowchart TB
    subgraph Browser["Browser trust boundary"]
        UI["UI"]
        DOMAIN["Domain projection"]
        CRYPTO["Cryptography"]
        IDB[("IndexedDB")]
    end

    subgraph Instance["fsplit instance"]
        API["HTTP API"]
        STORE["Store interface"]
        DB[("SQLite or PostgreSQL")]
    </subgraph

    UI <--> DOMAIN
    DOMAIN <--> CRYPTO
    DOMAIN <--> IDB
    CRYPTO <-->|"Opaque event envelopes"| API
    API <--> STORE
    STORE <--> DB
```

The group secret exists in the browser and URL fragment. It is not sent to the
server. Once an event is created, the browser encrypts its domain payload before
it enters the network or server persistence.

## Components

| Layer | Responsibility |
| --- | --- |
| PWA shell | Routing, screens, sheets, PWA lifecycle, and accessibility |
| Domain layer | Event validation, projection, split arithmetic, balances, and settlements |
| Cryptography | Link parsing, key derivation, and AES-GCM encryption |
| Local storage | IndexedDB records for groups, confirmed events, outbox events, projections, and app state |
| Sync engine | Triggers pull/push work, lifecycle transitions, retries, and local projection updates |
| HTTP server | Authentication framing, API validation, security headers, SPA delivery, and logging |
| Store abstraction | SQLite/PostgreSQL contract for groups and append-only events |
| Deployment | Embedded frontend, static Go binary, container image, healthchecks, and cleanup |

The UI depends on framework-independent domain behavior, while the domain and
sync code do not depend on Preact components.

## Main write path

```mermaid
sequenceDiagram
    participant U as User
    participant UI as UI
    participant D as Domain
    participant C as Cryptography
    participant S as Local storage
    participant API as Server

    U->>UI: Create or edit an expense
    UI->>D: Validate and build event
    D->>C: Encrypt event payload
    C->>S: Store encrypted event in outbox
    S-->>UI: Reload local projection
    UI->>API: Pull and push when available
    API-->>UI: Server-assigned sequence numbers
    UI->>S: Move confirmed events from outbox
```

The visible UI changes immediately after a local event is stored. A network
failure must not discard that event or roll back the local projection.

## Synchronization lifecycle

```mermaid
stateDiagram-v2
    [*] --> LocalPending: Create locally
    LocalPending --> Active: Initial sync succeeds
    Active --> Active: Pull/push succeeds
    Active --> Expired: Server 404, TTL, or event limit
    LocalPending --> Expired: Existing group is gone
    Expired --> [*]: Remove from device

    state "Not found" as NF
    [*] --> NF: Open unknown link
```

The lifecycle is part of the user contract. Details, retry behavior, and edge
cases are defined in [Data model and synchronization](data-model-and-sync.md).

## Persistence

SQLite is the default for a single instance and simple backups. PostgreSQL is
used for deployments that require multiple application replicas or existing
PostgreSQL infrastructure.

Both backends implement the same store contract:

- atomically create a group and its initial events;
- append events idempotently;
- assign monotonically increasing sequences;
- list events after a sequence;
- enforce TTL and event limits; and
- delete expired groups.

The application server remains backend-agnostic. Database-specific behavior is
isolated behind the store abstraction.

## API and protocol boundaries

The HTTP API carries:

- public group identifiers;
- bearer access tokens;
- encrypted event payloads;
- event and sequence metadata;
- instance metadata; and
- health status.

The API does not carry readable group names, participant names, descriptions,
amounts, or balances.

The wire format and payload types are described in
[HTTP API](api.md) and
[Data model and synchronization](data-model-and-sync.md).

## Key architectural invariants

1. A group link is the only durable data-transfer key.
2. The server must never become able to read domain events.
3. Local writes are durable before synchronization starts.
4. Server sequences determine confirmed event order.
5. Sequence assignment is independent of device clock values.
6. Read-only lifecycle states must not silently recreate expired groups.
7. Domain arithmetic uses integer minor units, not floating-point values.
8. SQLite and PostgreSQL implement the same observable behavior.

## Evolution rules

- Introduce an ADR for decisions that constrain future maintainers.
- Keep the overview stable; move changing implementation details beside the code.
- Update [Data model and synchronization](data-model-and-sync.md) and
  [HTTP API](api.md) when externally observable behavior changes.
- Do not repeat file names or property names unless they are part of the public
  contract.
