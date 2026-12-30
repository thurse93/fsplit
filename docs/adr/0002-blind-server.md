# 0002: The server stores only encrypted event envelopes

- Status: Accepted
- Date: 2026-12-30

## Context

The server synchronizes groups but must not be a readable copy of group data.
The cryptographic design should reduce operator and database exposure.

## Decision

The browser encrypts every domain event before it is sent to the server.
The server stores public envelope metadata and encrypted payload values, while
authentication uses a hash of the derived access token.

The server may observe group activity, sequence metadata, and traffic metadata,
but it must not receive readable group names, participants, expenses, or balances.

## Alternatives considered

- **Server-side encryption:** protects at-rest databases against some threats,
  but the server still has plaintext in memory and can read domain data.
- **Per-user encryption:** supports roles and recovery but requires accounts,
  key distribution, and persistent identity.
- **End-to-end encryption of only selected fields:** leaves metadata and partial
  descriptions exposed and creates inconsistent trust guarantees.

## Consequences

- Protocol and storage are opaque to the server.
- Database backups do not contain group encryption keys or links.
- Metadata leakage and traffic analysis remain possible.
- Every client must validate decrypted event types and values locally.

The full trust model is described in [Security model](../security.md).
