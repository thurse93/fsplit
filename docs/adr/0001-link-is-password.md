# 0001: The group link is the accountless access credential

- Status: Accepted
- Date: 2026-12-30

## Context

fsplit needs to invite people to a shared group without accounts, password
reset flows, or a central member directory. It also needs to protect group
contents from the server.

## Decision

The group link contains a secret used for both access and decryption.

The browser derives a public group ID, an encryption key, and an access token
from that secret. Possession of the link grants full read and write access.
There are no accounts or roles inside a group.

## Alternatives considered

- **Central accounts:** offers stronger identity and recovery features, but
  conflicts with the account-free and low-friction product goals.
- **Server-generated shared password:** creates server-visible credentials and
  introduces identity and reset systems.
- **Public group ID with separate encryption key:** supports separate sharing
  roles, but would add permission and key-management complexity.

## Consequences

- Losing the link is effectively losing recovery access.
- Forwarding the link grants equal-trust access.
- Multi-device access depends on local import or transfer of the link.
- The server does not require a member identity system.

Link format and key derivation are defined in [Security model](../security.md).
