# Documentation

This directory contains the project documentation. The README is the
recommended entry point for a first evaluation.

## Documentation map

| Topic | Document |
| --- | --- |
| First run | [Getting started](getting-started.md) |
| Deployment and runtime settings | [Deployment and operations](operations.md) |
| Development and tests | [Development](development.md) |
| System shape and trust boundaries | [Architecture](architecture.md) |
| Encryption and privacy | [Security model](security.md) |
| Domain events and synchronization | [Data model and synchronization](data-model-and-sync.md) |
| HTTP endpoints | [HTTP API](api.md) |
| User experience | [UI principles](ui.md) |
| CI and releases | [CI and releases](ci-and-releases.md) |
| Future directions | [Roadmap](roadmap.md) |
| Durable decisions | [Architecture decision records](adr/README.md) |

## Reading rules

- **Normative documents** define behavior that implementations must preserve:
  security, data model, synchronization, API, and lifecycle documents.
- **Operational documents** describe how to run or test the current project.
- **Descriptive documents** explain the current system and should avoid
  implementation-only details.
- **ADRs** record decisions that are expensive or disruptive to reverse.

Use the smallest document that can answer the question. For example, do not
read the HTTP API to understand why the server cannot decrypt a group.

## Documentation durability

Documentation should describe invariants, boundaries, and externally visible
behavior rather than exhaustively mirror source code.

When a change updates a stable contract, update the canonical document and tests
together. Avoid duplicating configuration tables and API shapes across many
pages. Link to the canonical source instead.

Diagrams are used only when they explain a critical state or trust boundary:
system context, write/sync flow, and group lifecycle. Implementation-specific
class diagrams are not part of this documentation set.
