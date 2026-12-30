# Roadmap

This document records possible future directions. It is descriptive, not a
commitment or an implementation specification.

For current decisions and accepted constraints, see
[Architecture decision records](adr/README.md).

## Candidate improvements

| Area | Direction |
| --- | --- |
| Lifecycle warnings | Warn before inactivity expiry or near the configured event limit |
| Initial sync | Improve progress and performance for first-time loading of large groups |
| Analysis | Add client-side expense and timeline views |
| Payer UI | Support more than one payer in the editing interface |
| Localization | Add more languages and optionally right-to-left layouts |
| Expense entry | Add faster payer switching for frequently used participants |
| Device recovery | Evaluate an encrypted group-index vault protected by a recovery code |

## Explicitly not planned for the core model

- User accounts or password recovery
- Roles, read-only links, or member bans
- Real-time peer-to-peer or WebSocket synchronization
- Multiple currencies within one group
- Attachments or receipts
- Categories or budgets
- PDF or CSV export as the primary accounting record
- Server-side deletion of a group for every participant
- Federation or cross-instance roaming

These exclusions may be reconsidered only through a documented architecture
decision. A candidate item in this roadmap must also define:

1. the user problem;
2. the privacy and security implications;
3. whether it changes the wire protocol or local format;
4. migration and compatibility requirements; and
5. the verification strategy.
