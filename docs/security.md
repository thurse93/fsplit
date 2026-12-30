# Security model

fsplit follows a link-is-the-password model. The group link is both the invitation
and the cryptographic secret. The server acts as a blind synchronization buffer:
it stores and transports opaque encrypted event envelopes.

## Link and key derivation

A group link uses this format:

```text
https://example.com/#v1.<secret>
```

The fragment is never sent by browsers in HTTP requests. It remains in the
browser and is used to derive all keys for the group.

The secret is 32 cryptographically random bytes, encoded as 43 Base64URL
characters without padding. HKDF-SHA-256 with a 32-byte zero salt derives:

| Derived value | Purpose | Length |
| --- | --- | --- |
| Group ID | Public API path identifier | 16 bytes |
| Encryption key | AES-256-GCM event encryption | 32 bytes |
| Access token | Bearer credential for group API calls | 32 bytes |

The access token is sent as `Authorization: Bearer <token>`. The server stores
only its SHA-256 hash and never receives the raw secret or encryption key.

## Event encryption

Every event is encrypted separately:

- AES-256-GCM with a 256-bit key;
- a fresh 12-byte random initialization vector;
- a 16-byte authentication tag;
- additional authenticated data binding the protocol version, group ID, and event ID.

The encrypted payload is never plaintext JSON. Event validation happens only
after successful decryption and authentication in the browser.

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Server

    B->>B: Derive group ID and keys
    B->>B: Validate domain event
    B->>B: Encrypt event payload
    B->>S: POST opaque envelope
    S-->>B: Store and return encrypted envelope
    B->>B: Authenticate, decrypt, and project event
```

## Server trust boundary

The server can observe:

- public group IDs;
- hashed access credentials;
- encrypted envelope sizes;
- event IDs and sequence numbers;
- activity timestamps;
- request metadata such as IP and user-agent where configured at the edge.

The server cannot read:

- group names;
- participants;
- currencies;
- expense descriptions;
- amounts;
- balances;
- settlements;
- the group secret;
- or the encryption key.

This is a blind-server model, not an anonymity model. Operators may still see
traffic metadata and database metadata.

## Authorization

Possession of the link grants full read and write access to the group. fsplit
does not distinguish accounts, roles, administrators, or read-only members.

Missing or malformed bearer credentials return `401`. A missing group, expired
group, or incorrect bearer credential returns the same `404` response. This
prevents a caller from distinguishing which group IDs exist.

The HTTP API is same-origin and sends no cross-origin resource sharing headers.

## Trust and privacy limitations

The security model deliberately accepts the following limits:

- **Link loss:** without a copy of the link or a usable local IndexedDB copy,
  the group cannot be recovered.
- **Link forwarding:** anyone receiving a link becomes an equal-trust member.
- **Malicious link holders:** they can add, edit, or delete events available
  to the group.
- **Offline modification:** server sequences are authoritative for conflicts,
  while device clocks are not used to decide event order.
- **Metadata:** timing and event counts remain visible to the server and may be
  visible to the network operator.
- **Database loss:** local clients may have data that the server no longer has,
  but clients must not be treated as a server backup.

## Deployment requirements

Production instances should use HTTPS. WebCrypto and PWA service workers require
secure contexts except on localhost.

Configure the reverse proxy to:

- enforce HTTPS;
- apply API rate limits;
- preserve application security headers;
- limit request-body size;
- avoid logging authorization headers; and
- avoid caching `index.html`, the service worker, or the web manifest.

The application sets content security, frame, MIME-sniffing, referrer, and
cache headers. Do not replace these headers with weaker configuration.

## Operator content

Optional operator announcements use strict, HTML-free formatting. The client
supports only bold text, italic text, and HTTP(S) links. It must not interpret
announcement or user text as HTML.

Privacy and legal URLs should point to a separate origin or subdomain when
possible, because installed PWAs may open external links outside the app
experience.

## Logging

Server logs must not contain:

- authorization headers or access tokens;
- raw group IDs;
- event IDs or payloads;
- encrypted payload or initialization-vector values;
- PostgreSQL passwords or DSN values;
- database password file contents;
- user IP addresses, user-agent strings, or referrer headers; or
- full operator announcement text.

Debug logging may use an ephemeral HMAC-derived group correlation tag, not a
raw group identifier.

## Backups and recovery

Backups protect the encrypted synchronization database, not link recovery.
The group secret is not stored in server backups.

Operators should:

- back up SQLite safely while the server is stopped or through the SQLite backup API;
- use PostgreSQL backup tools for PostgreSQL deployments;
- protect backups according to instance metadata policies; and
- test restore procedures regularly.

See [Deployment and operations](operations.md) for commands and deployment
details.
