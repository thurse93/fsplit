# 0007: Synchronization is pull/push based rather than real-time

- Status: Accepted
- Date: 2026-12-30

## Context

The app needs reliable offline synchronization on mobile devices, including
older or intermittent network environments.

## Decision

The client periodically pulls confirmed events and pushes local outbox events.
Network reconnects, foreground changes, writes, and manual actions trigger sync.
The server does not require WebSockets or server-sent events.

## Alternatives considered

- **WebSockets:** provide lower latency but add connection lifecycle and
  reliability complexity.
- **Server-sent events:** offer unidirectional push but remain limited by
  proxies and mobile lifecycle behavior.
- **Push notifications:** can wake a PWA but do not provide sufficient portable
  synchronization semantics.

## Consequences

- Updates are eventually visible, not live.
- Sync can be restarted after every network or app lifecycle transition.
- The server stays stateless apart from persisted event data.
- The client remains responsible for batching and retry state.
