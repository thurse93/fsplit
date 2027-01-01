# Data model and synchronization

This document describes fsplit's domain events and synchronization contract.
It covers stable behavior rather than implementation class names or storage
library details.

## Domain entities

A group has:

- a fixed currency;
- a fixed number of currency minor-unit digits;
- a name;
- active and deleted participants;
- expenses;
- settlements; and
- creation and update metadata.

A participant has a stable ID and a display name. A participant can be renamed,
but deleting it is allowed only while no active entry references it.

An expense has:

- a description;
- a date;
- a payer or future-compatible payer set;
- an amount;
- an equal, exact, or shares split; and
- an update timestamp.

A settlement records a transfer between two participants, an amount, a date,
and an optional note. It does not count toward total expenses.

## Event types

The append-only event log contains these domain operations:

| Event | Effect |
| --- | --- |
| `group.init` | Create the group and its initial metadata |
| `group.meta.update` | Rename the group |
| `participant.upsert` | Create or rename a participant |
| `participant.delete` | Mark a participant deleted |
| `entry.upsert` | Create or fully replace an expense or settlement |
| `entry.delete` | Remove an entry using a tombstone |

Each event is encrypted before synchronization. Event payloads are validated
against the protocol version and domain constraints after decryption.

An entry update is complete and atomic: a device replaces the relevant entry
from a validated payload rather than merging partial fields.

## Money and split rules

Every amount is stored as an integer in the smallest currency unit. Decimal
values are converted only from validated text input and are never represented
by floating-point arithmetic.

The split modes are:

- **Equal:** divide the expense among selected participants;
- **Exact:** assign exact integer amounts to selected participants;
- **Shares:** divide by integer weights and distribute rounding deterministically.

The sum of exact or computed splits must equal the expense amount. Balances and
suggested settlements are derived by the same deterministic domain projection
on every device.

## Conflict model

The server assigns a strictly monotonic sequence to each confirmed event. Device
clock values do not decide conflict order.

- Different entries merge by sequence.
- Updating or deleting the same entry is last-write-wins.
- The last event accepted by the server is the authoritative complete entry state.
- An offline participant conflict can mark that participant deleted while it
  remains referenced; the UI can still display it until history is clean.

This is intentionally simple. The system does not perform semantic three-way
merge or retain a visible edit history.

## Group lifecycle

```mermaid
stateDiagram-v2
    [*] --> LocalPending: Create on device
    LocalPending --> Active: Initial sync succeeds
    Active --> Active: Pull and push
    Active --> Expired: Server copy unavailable or limit reached
    Expired --> [*]: Removed locally

    state "Not found" as NF
    [*] --> NF: Open unknown link
```

| State | Meaning | Allowed behavior |
| --- | --- | --- |
| `local_pending` | The group was created locally and never completed initial sync | Read and edit locally; share only with an offline warning |
| `active` | The group has synchronized at least once | Pull and push while network is available |
| `expired` | The server copy is gone or the event limit prevents writes | Read locally; no network write or implicit recreation |
| `not_found` | A never-known link did not match a server group | Show a status screen and allow retry |

The server enforces the distinction between creating a new group and appending
to an existing group. An expired group must never be silently recreated by late
offline events.

## Synchronization flow

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server

    C->>S: Pull events after last confirmed sequence
    S-->>C: Encrypted events, last sequence, has-more
    C->>C: Decrypt and project confirmed events
    C->>S: Push local outbox events
    S-->>C: Dedupe and assign sequences
    C->>C: Confirm outbox events and rebuild projection
    C->>S: Final pull if remote writes were observed
```

Synchronization is pull-based and triggered by:

- opening or revisiting a group;
- app foreground or network reconnect events;
- a local write;
- a manual refresh; or
- first opening a known or unknown link.

The implementation may batch work, but the behavior remains an eventual sync
without a persistent real-time connection.

## Pull behavior

The client pulls events after its confirmed sequence, in bounded pages. It:

1. decrypts and validates each event;
2. skips an individually corrupt event without blocking the group;
3. advances confirmed sequence through contiguous server sequence values;
4. persists valid events and a projection snapshot; and
5. continues until the server returns no more pages.

A corrupted event is reported once locally and can be skipped, but it is not
converted into a valid domain event.

## Push behavior

Local domain changes are stored in an outbox before the network sync starts.
Push operations:

- deduplicate event IDs;
- assign server sequences;
- preserve atomic batch limits;
- retain unconfirmed events after network errors; and
- serialize sync work for one group.

The first sync of a locally created group uses group creation rather than a
regular append. Subsequent retries are idempotent.

## Changed server history

Each confirmed server position has an immutable `seqMark` in addition to its
sequence. Before pulling or pushing, a client checks a known position against
the current server history. If the position is missing or its mark differs,
the client pauses edits, drops that group's outbox, and rebuilds its confirmed
events and projection from the current server history. The UI reports how many
unsynced changes were discarded; previously confirmed events can also be lost.

A matching known position means the client pulls newer events and then pushes
its outbox as usual. A client cannot detect a restore that preserves its known
history prefix, so an older offline edit can still be accepted and win under
the normal last-write-wins rule. A history mismatch indicates changed server
history, not necessarily a restore.

## Local storage

The browser stores:

- group IDs and secrets;
- lifecycle and last-synchronized sequence;
- cached display metadata;
- confirmed encrypted events;
- local outbox events;
- projected group state;
- the last observed inactivity timestamp and instance limits for lifecycle
  warnings; and
- local-only settings such as language and device participant identity.

IndexedDB is the source for local rendering. Cached names are not a substitute
for the confirmed projection.

An IndexedDB export can transfer group links between devices. It is not a
continuous account-based synchronization mechanism.

History downloads use temporary IndexedDB stages protected by Web Locks.
Abandoned stages are removed at startup and on later attempts; active stages
in other tabs are left untouched. Removing a group invalidates its active
stages. History building and pushing changes require a browser with Web Locks
in a secure context; without it, existing local data remains available, but a
history cannot be safely built or rebuilt and pending changes cannot be pushed.
Update or close older application tabs before using a new version, since older
versions do not participate in this coordination.

## TTL and inactivity

The server deletes a group after a configured period of write inactivity.
Reading events does not reset inactivity.

Only a successful write updates inactivity:

- appending at least one new event; or
- the idempotent path that stores a missing initial event.

An exact full-read can still refresh no server state. A cleanup worker removes
expired groups according to the configured TTL.

When TTL is disabled, groups are retained until removed manually by database
operators or otherwise.

## Event limit

The event limit is a configurable maximum for events in one group.

- `0` disables the limit.
- A batch that would exceed the limit is rejected atomically.
- An idempotent retry of events already stored remains successful.
- Reading remains possible after a group reaches the limit.
- The client transitions the group to read-only after observing the limit.
- If an unsent batch is too large for the remaining capacity, the client retains
  the entire batch and reports synchronization as blocked rather than splitting
  it. Pushes from different tabs are serialized so a concurrent attempt cannot
  split the batch before it is marked blocked. A later retry sends the same
  batch together.
- Pending local changes remain visible but unconfirmed, so displayed balances
  may differ from those on other devices until synchronization succeeds.
- TTL cleanup can still expire the server copy.

The default limit and API behavior are part of [HTTP API](api.md).
