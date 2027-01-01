package store

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
)

const SeqMarkBytes = 16

var (
	// ErrGroupNotFound is returned when a group does not exist, has expired, or the access token does not match.
	ErrGroupNotFound = errors.New("group not found")

	// ErrGroupConflict is returned when creating a group that already exists with a different token or initial event.
	ErrGroupConflict = errors.New("group conflict")

	// ErrGroupEventLimitReached is returned when persisting new events would exceed the configured per-group event limit.
	ErrGroupEventLimitReached = errors.New("group event limit reached")

	// ErrHistoryConflict is returned when a client's known event position is absent or has a different mark.
	ErrHistoryConflict = errors.New("group history conflict")
)

// KnownPosition identifies a server event that the client already has in its confirmed history.
// Seq zero denotes an unanchored history and has no mark.
type KnownPosition struct {
	Seq     int64
	SeqMark []byte
}

// NewEvent represents an incoming encrypted event envelope before server sequence assignment.
type NewEvent struct {
	EventID         string
	ProtocolVersion int
	IV              []byte
	Payload         []byte
}

// Event represents a persisted encrypted event envelope with its server-assigned sequence number.
type Event struct {
	Seq             int64
	EventID         string
	ProtocolVersion int
	SeqMark         []byte
	IV              []byte
	Payload         []byte
}

// AcceptedEvent maps a client-provided event ID to its assigned sequence number.
type AcceptedEvent struct {
	EventID string
	Seq     int64
	SeqMark []byte
}

// CreateGroupResult summarizes the outcome of a CreateGroup operation.
type CreateGroupResult struct {
	Created      bool
	Accepted     []AcceptedEvent
	LastSeq      int64
	LimitReached bool
	// LastActivityAt is the Unix time (seconds) of the latest write that stored a new event.
	LastActivityAt int64
}

// AppendEventsResult summarizes the outcome of an AppendEvents operation.
type AppendEventsResult struct {
	Accepted       []AcceptedEvent
	LastSeq        int64
	LastActivityAt int64
	LimitReached   bool
}

// ListEventsResult contains a paginated slice of persisted group events.
type ListEventsResult struct {
	Events         []Event
	LastSeq        int64
	LastActivityAt int64
	HasMore        bool
	LimitReached   bool
}

// Store defines the persistence contract for encrypted groups and events.
type Store interface {
	// CreateGroup atomically creates a new group with its initial events, or idempotently
	// completes an interrupted initial creation when accessTokenHash and events[0].EventID match.
	// Returns ErrGroupEventLimitReached if persisting new events would exceed the configured per-group event limit.
	CreateGroup(ctx context.Context, groupID string, accessTokenHash []byte, events []NewEvent) (CreateGroupResult, error)

	// ListEvents returns up to limit events with seq > afterSeq without updating last_activity_at.
	// Returns ErrGroupNotFound if the group does not exist, has expired, or accessTokenHash does not match.
	ListEvents(ctx context.Context, groupID string, accessTokenHash []byte, afterSeq int64, limit int, known ...KnownPosition) (ListEventsResult, error)

	// AppendEvents atomically appends new events to an existing, non-expired group while skipping
	// already stored event IDs idempotently. Updates last_activity_at only if at least one new event was stored.
	// Returns ErrGroupNotFound if the group does not exist, has expired, or accessTokenHash does not match.
	// Returns ErrGroupEventLimitReached if persisting new events would exceed the configured per-group event limit.
	AppendEvents(ctx context.Context, groupID string, accessTokenHash []byte, events []NewEvent, known ...KnownPosition) (AppendEventsResult, error)

	// DeleteExpiredGroups permanently removes all groups whose inactivity exceeds the configured TTL
	// (including cascading deletion of their events) and returns the number of deleted groups.
	DeleteExpiredGroups(ctx context.Context) (int64, error)

	// Ping verifies that the underlying storage backend is reachable.
	Ping(ctx context.Context) error

	// Close releases underlying storage resources.
	Close() error
}

func validateKnownPosition(known []KnownPosition) (KnownPosition, error) {
	if len(known) > 1 {
		return KnownPosition{}, errors.New("at most one known position may be provided")
	}
	if len(known) == 0 {
		return KnownPosition{}, nil
	}

	position := known[0]
	if position.Seq < 0 {
		return KnownPosition{}, errors.New("known position sequence must be >= 0")
	}
	if position.Seq == 0 {
		if len(position.SeqMark) != 0 {
			return KnownPosition{}, errors.New("position zero must not have a mark")
		}
		return position, nil
	}
	if len(position.SeqMark) != SeqMarkBytes {
		return KnownPosition{}, fmt.Errorf("known position seqMark must be %d bytes", SeqMarkBytes)
	}
	return position, nil
}

func newSeqMark() ([]byte, error) {
	seqMark := make([]byte, SeqMarkBytes)
	if _, err := rand.Read(seqMark); err != nil {
		return nil, fmt.Errorf("generate event seqMark: %w", err)
	}
	return seqMark, nil
}
