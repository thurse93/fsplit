# HTTP API

The fsplit API is same-origin and is intended for the bundled PWA. It does not
provide CORS access to other origins.

All API requests and responses use JSON with `Content-Type:
application/json; charset=utf-8` unless stated otherwise.

## Authentication

Group endpoints require:

```http
Authorization: Bearer <accessToken>
```

An absent or malformed token returns `401 Unauthorized`. A group ID that does not
exist, is expired, or does not match the access token returns `404 Not Found`
with `group_not_found`. This makes missing credentials and wrong credentials
indistinguishable from an unknown group.

## Error format

```json
{
  "error": {
    "code": "invalid_request",
    "message": "A human-readable explanation."
  }
}
```

Machine-readable codes include:

| Code | Typical status |
| --- | --- |
| `unauthorized` | `401` |
| `group_not_found` | `404` |
| `invalid_request` | `400` |
| `unsupported_media_type` | `415` |
| `payload_too_large` | `413` |
| `group_conflict` | `409` |
| `group_event_limit_reached` | `409` |
| `history_conflict` | `409` |
| `service_unavailable` | `503` |
| `internal_error` | `500` |

## Request limits

| Resource | Limit |
| --- | --- |
| Request body | 128 KiB |
| Events in one create or append request | 40 |
| Ciphertext and GCM tag per event | 8 KiB |
| Pull page | 200 events |
| Client push body | 96 KiB, as a lower bound for proxy headroom |

The server validates the decoded event payload size, not the Base64URL
representation size.

## Create a group

```http
POST /api/v1/groups
```

The request identifies the group and contains the initial encrypted events:

```json
{
  "groupId": "<22-character Base64URL>",
  "events": [
    {
      "eventId": "<UUID>",
      "v": 1,
      "iv": "<12-byte IV, Base64URL>",
      "payload": "<encrypted payload>"
    }
  ]
}
```

- `201 Created` for a new group.
- `200 OK` for an idempotent retry that matches the existing credentials and
  initial event.
- `409 group_conflict` if the group ID already belongs to another token or
  initial event.
- `409 group_event_limit_reached` if the batch would exceed the configured limit.

Each stored event receives a random, immutable 16-byte `seqMark`. It is encoded
as unpadded Base64URL and is independent of `eventId`. A `seqMark` stays the
same for an idempotent retry; if a restore loses an event and the sequence is
later reused, the new event receives a different mark.

The response contains accepted event IDs, server-assigned sequences, and
sequence marks:

```json
{
  "groupId": "<groupId>",
  "accepted": [
    {
      "eventId": "<UUID>",
      "seq": 1,
      "seqMark": "<16-byte Base64URL>"
    }
  ],
  "lastSeq": 1,
  "lastActivityAt": 1700000000
}
```

`lastActivityAt` is the time of the latest successful write, in Unix seconds.

## Pull events

```http
GET /api/v1/groups/{groupId}/events?after=0&limit=200&knownSeq=0
Authorization: Bearer <accessToken>
```

Query parameters:

- `after`: sequence number after which to return events; default `0`;
- `limit`: page size from `1` through `200`; default `200`.
- `knownSeq` and `knownSeqMark`: optional known server position to check. For a
  positive sequence, `knownSeqMark` must be the 16-byte Base64URL `seqMark`
  returned by create, pull, or push. Sequence `0` has no mark. An omitted known
  position means sequence `0`, for a newly opened or imported group.

The known position check and returned page observe the same database snapshot.
Reading does not update the group's inactivity timestamp. A missing position
or a seqMark mismatch returns `409 history_conflict`.

Response:

```json
{
  "events": [
    {
      "seq": 12,
      "eventId": "<UUID>",
      "seqMark": "<16-byte Base64URL>",
      "v": 1,
      "iv": "<Base64URL>",
      "payload": "<Base64URL>"
    }
  ],
  "lastSeq": 12,
  "hasMore": false,
  "limitReached": false,
  "lastActivityAt": 1700000000
}
```

`limitReached` is `true` when the configured event limit is reached or exceeded.

## Append events

```http
POST /api/v1/groups/{groupId}/events
Authorization: Bearer <accessToken>
```

Request:

```json
{
  "events": [
    {
      "eventId": "<UUID>",
      "v": 1,
      "iv": "<Base64URL>",
      "payload": "<Base64URL>"
    }
  ],
  "knownPosition": {
    "seq": 12,
    "seqMark": "<16-byte Base64URL>"
  }
}
```

- `200 OK` for appended or idempotently retried events;
- `404 Not Found` for missing, expired, or incorrectly authenticated groups;
- `409 group_event_limit_reached` if a batch would exceed the event limit;
- `409 history_conflict` if `knownPosition` is missing from the current history
  or its mark differs;
- `400 Bad Request` for malformed events or too many events.

A push updates write inactivity only when at least one new event is stored.
Already stored event IDs are acknowledged with their existing sequence numbers.
Accepted events include their seqMarks, including idempotent retries.
The known position check and append are atomic. Successful responses include
`lastActivityAt`.

## Instance metadata

```http
GET /api/v1/meta
```

This public endpoint requires no bearer token.

```json
{
  "protocolVersion": 1,
  "announcement": null,
  "popularCurrencies": ["USD", "EUR", "GBP"],
  "legal": {
    "privacyUrl": null,
    "legalUrl": null
  },
  "limits": {
    "groupTtlDays": 365,
    "groupMaxEvents": 5000
  }
}
```

The response does not persist stale metadata in the PWA for announcements.
Popular currencies may be cached locally. TTL or event-limit values are `null`
when disabled.

## Health check

```http
GET /healthz
```

The endpoint checks database connectivity and returns:

```json
{ "status": "ok" }
```

with `200 OK`, or `503 Service Unavailable` if storage is unavailable.
