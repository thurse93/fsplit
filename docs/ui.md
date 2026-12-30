# UI principles

This document describes the stable user experience of fsplit. Component names,
CSS implementation, and ephemeral UI edge cases belong in the code and tests.

## Layout

- Mobile-first: use the full viewport width on phones.
- Desktop: center the application in a narrow content column.
- Two navigation levels: home and open group.
- Use bottom sheets for forms and settings.
- Keep primary write actions in the thumb zone.
- Do not introduce a separate desktop information architecture.

## Core screens

| Screen | Purpose |
| --- | --- |
| Home | Show locally known groups and open or create a group |
| Group | Show expenses and balances for one group |
| Link status | Explain invalid, missing, offline, or unsupported links |
| New group | Create a group and identify the local participant |
| Expense editor | Create or edit an expense |
| Settlement editor | Record or edit a debt settlement |
| Sharing | Copy, share, or display the group link |
| Settings | Change language and manage local links or identity |

## Home screen

The home screen lists locally known groups by last-opened time. It provides
actions to create a group or open a group from a link.

A group is not deleted from the server when it is removed from the home screen.
Removal is protected by a confirmation and a different warning for an unsynced
group.

## Group screen

An open group has two primary tabs:

- **Expenses:** total expenses and chronological expense or settlement entries
- **Balances:** participant balances and suggested settlements

The expense feed includes a windowed view for large groups. Totals and balances
continue to cover the complete loaded projection, not only the visible window.

## Interaction rules

- Local writes update the UI immediately.
- Network operations do not wait for forms or block local editing.
- Open sheets preserve user input while synchronization refreshes underlying data.
- Leaving a view discards stale async results from that view.
- Entry deletion is followed by a short undo window.
- Participant deletion is blocked while that participant is referenced.
- The app never asks for an account or password.

## Group lifecycle

| State | User-visible behavior |
| --- | --- |
| Local pending | The group is usable offline and has not completed initial sync |
| Active | The group has synced at least once |
| Expired | The server copy is unavailable or the event limit was reached |
| Not found | A first-opened link could not be matched to a server group |

Expired groups remain readable locally and become read-only. Local pending
groups must show a sharing warning until initial synchronization succeeds.
Groups approaching inactivity expiry or the event limit show a warning in the
group overview and in the group.

## Sharing

Sharing provides a copy link, platform share, and QR code. Every shared control
must communicate that possession of the link grants full read and write access.

Unsynchronized groups must not appear fully synchronized. The sharing interface
therefore distinguishes:

- never synchronized;
- synchronized with a local outbox; and
- read-only or unavailable.

## Input and validation

- Keep primary actions enabled until submission is attempted.
- Validate the complete form and focus the first invalid field.
- Remove field errors immediately after correction.
- Use amount fields with the locale-independent decimal separators `.` and `,`.
- Never silently remove thousands separators or truncate decimal places.
- Keep participant and currency choices understandable during offline use.

Amounts are stored as integer minor units. Formatting is locale-aware, while
parsing remains strict and independent of the selected UI language.

## Accessibility

- Maintain at least WCAG AA contrast.
- Use semantic headers and landmarks.
- Keep interactive targets at least 44 by 44 pixels.
- Use ARIA dialogs, alerts, live regions, tabs, and focus restoration.
- Trap focus inside modal sheets and return it to the trigger on close.
- Never communicate balance or error meaning by color alone.
- Use logical CSS directions and preserve RTL-compatible layout properties.

## PWA behavior

- Service worker updates happen silently.
- The app asks storage persistence as a best-effort browser capability.
- Offline creation, editing, and viewing do not depend on a network round trip.
- Critical UI states are reconstructed from local data, not a network cache.
- Legal links and other instance metadata must not leak data across origins.

## Design authority

When a UI behavior is externally observable and stable, document it here.
Detailed component behavior belongs in the relevant component test. If the
behavior changes a data or security invariant, update the
[data model](data-model-and-sync.md) or [security model](security.md) as well.
