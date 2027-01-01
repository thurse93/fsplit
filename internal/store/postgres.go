package store

import (
	"bytes"
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var postgresSchemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS groups (
		last_seq          BIGINT           NOT NULL DEFAULT 0,
		created_at        BIGINT           NOT NULL,
		last_activity_at  BIGINT           NOT NULL,
		group_id          TEXT COLLATE "C" PRIMARY KEY,
		access_token_hash BYTEA            NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_groups_last_activity
		ON groups (last_activity_at)`,
	`CREATE TABLE IF NOT EXISTS events (
		seq              BIGINT           NOT NULL,
		protocol_version SMALLINT         NOT NULL,
		group_id         TEXT COLLATE "C" NOT NULL,
		event_id         TEXT COLLATE "C" NOT NULL,
		seq_mark    BYTEA            NOT NULL,
		iv               BYTEA            NOT NULL,
		payload          BYTEA            NOT NULL,
		PRIMARY KEY (group_id, seq),
		UNIQUE (group_id, event_id) INCLUDE (seq),
		FOREIGN KEY (group_id) REFERENCES groups (group_id) ON DELETE CASCADE,
		CONSTRAINT events_seq_mark_size CHECK (octet_length(seq_mark) = 16)
	)`,
	// Avoid wasted TOAST compression attempts on incompressible AES-GCM ciphertext.
	`ALTER TABLE events ALTER COLUMN payload SET STORAGE EXTERNAL`,
}

// PostgresOptions configures a PostgreSQL-backed Store.
type PostgresOptions struct {
	// DSN is a PostgreSQL URI or libpq keyword/value connection string.
	DSN string
	// Password optionally overrides ConnConfig.Password when non-empty.
	Password string
	// TTL is the inactivity duration after which groups expire. Zero disables expiration.
	TTL time.Duration
	// MaxEvents is the maximum number of stored events per group. Zero disables the limit.
	MaxEvents int
	// Now optionally overrides the clock used for timestamps and TTL checks.
	Now func() time.Time
}

// PostgresStore implements Store backed by PostgreSQL via pgxpool.
type PostgresStore struct {
	pool      *pgxpool.Pool
	ttl       time.Duration
	maxEvents int64
	now       func() time.Time
}

// OpenPostgres opens a PostgreSQL connection pool, verifies connectivity, and initializes the schema.
func OpenPostgres(ctx context.Context, opts PostgresOptions) (*PostgresStore, error) {
	if strings.TrimSpace(opts.DSN) == "" {
		return nil, errors.New("postgres dsn must not be empty")
	}
	if opts.TTL < 0 {
		return nil, errors.New("ttl must be >= 0")
	}
	if opts.TTL > 0 && opts.TTL < time.Second {
		return nil, errors.New("ttl must be 0 or at least 1 second")
	}
	if opts.MaxEvents < 0 {
		return nil, errors.New("maxEvents must be >= 0")
	}

	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	poolCfg, err := pgxpool.ParseConfig(opts.DSN)
	if err != nil {
		// Never return the raw pgxpool.ParseConfig error as it may include the raw DSN or password.
		return nil, errors.New("parse postgres dsn: invalid connection string")
	}
	if opts.Password != "" {
		poolCfg.ConnConfig.Password = opts.Password
	}

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("create postgres pool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres database: %w", err)
	}

	for _, stmt := range postgresSchemaStatements {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			pool.Close()
			return nil, fmt.Errorf("initialize postgres schema: %w", err)
		}
	}
	return &PostgresStore{
		pool:      pool,
		ttl:       opts.TTL,
		maxEvents: int64(opts.MaxEvents),
		now:       nowFn,
	}, nil
}

func (s *PostgresStore) ttlSeconds() int64 {
	return int64(s.ttl / time.Second)
}

func (s *PostgresStore) isExpired(lastActivityAt, nowUnix int64) bool {
	ttlSec := s.ttlSeconds()
	if ttlSec <= 0 {
		return false
	}
	return nowUnix-lastActivityAt > ttlSec
}

func (s *PostgresStore) isLimitReached(lastSeq int64) bool {
	return s.maxEvents > 0 && lastSeq >= s.maxEvents
}

// CreateGroup atomically creates a group with its initial events or idempotently retries an interrupted creation.
func (s *PostgresStore) CreateGroup(ctx context.Context, groupID string, accessTokenHash []byte, events []NewEvent) (CreateGroupResult, error) {
	if groupID == "" {
		return CreateGroupResult{}, errors.New("groupID must not be empty")
	}
	if len(accessTokenHash) != 32 {
		return CreateGroupResult{}, errors.New("accessTokenHash must be 32 bytes")
	}
	if len(events) == 0 {
		return CreateGroupResult{}, errors.New("events must not be empty")
	}

	nowUnix := s.now().UTC().Unix()

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return CreateGroupResult{}, fmt.Errorf("begin create group tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	for {
		tag, err := tx.Exec(ctx,
			`INSERT INTO groups (group_id, access_token_hash, last_seq, created_at, last_activity_at)
			 VALUES ($1, $2, 0, $3, $3)
			 ON CONFLICT (group_id) DO NOTHING`,
			groupID, accessTokenHash, nowUnix,
		)
		if err != nil {
			return CreateGroupResult{}, fmt.Errorf("insert group: %w", err)
		}

		if tag.RowsAffected() == 1 {
			accepted, newLastSeq, _, err := insertEventsIdempotentPG(ctx, tx, groupID, 0, s.maxEvents, events)
			if err != nil {
				return CreateGroupResult{}, err
			}

			if _, err := tx.Exec(ctx,
				`UPDATE groups SET last_seq = $1 WHERE group_id = $2`,
				newLastSeq, groupID,
			); err != nil {
				return CreateGroupResult{}, fmt.Errorf("update initial last_seq: %w", err)
			}

			if err := tx.Commit(ctx); err != nil {
				return CreateGroupResult{}, fmt.Errorf("commit create group: %w", err)
			}

			return CreateGroupResult{
				Created:        true,
				Accepted:       accepted,
				LastSeq:        newLastSeq,
				LastActivityAt: nowUnix,
				LimitReached:   s.isLimitReached(newLastSeq),
			}, nil
		}

		// Group already existed at insert time; lock and inspect it.
		var (
			storedHash     []byte
			lastSeq        int64
			lastActivityAt int64
		)
		err = tx.QueryRow(ctx,
			`SELECT access_token_hash, last_seq, last_activity_at
			 FROM groups
			 WHERE group_id = $1
			 FOR UPDATE`,
			groupID,
		).Scan(&storedHash, &lastSeq, &lastActivityAt)
		if errors.Is(err, pgx.ErrNoRows) {
			// Group was purged concurrently between INSERT and SELECT FOR UPDATE; retry insert.
			continue
		}
		if err != nil {
			return CreateGroupResult{}, fmt.Errorf("query existing group: %w", err)
		}

		if s.isExpired(lastActivityAt, nowUnix) {
			// Treat an expired group identically to one already removed by the cleanup worker.
			if _, err := tx.Exec(ctx, `DELETE FROM groups WHERE group_id = $1`, groupID); err != nil {
				return CreateGroupResult{}, fmt.Errorf("purge expired group before create: %w", err)
			}
			continue
		}

		if subtle.ConstantTimeCompare(storedHash, accessTokenHash) != 1 {
			return CreateGroupResult{}, ErrGroupConflict
		}

		var firstEventID string
		err = tx.QueryRow(ctx,
			`SELECT event_id FROM events WHERE group_id = $1 AND seq = 1`,
			groupID,
		).Scan(&firstEventID)
		if errors.Is(err, pgx.ErrNoRows) {
			return CreateGroupResult{}, ErrGroupConflict
		}
		if err != nil {
			return CreateGroupResult{}, fmt.Errorf("query initial event: %w", err)
		}
		if firstEventID != events[0].EventID {
			return CreateGroupResult{}, ErrGroupConflict
		}

		accepted, newLastSeq, insertedAny, err := insertEventsIdempotentPG(ctx, tx, groupID, lastSeq, s.maxEvents, events)
		if err != nil {
			return CreateGroupResult{}, err
		}
		if insertedAny {
			lastActivityAt = nowUnix
			if _, err := tx.Exec(ctx,
				`UPDATE groups SET last_seq = $1, last_activity_at = $2 WHERE group_id = $3`,
				newLastSeq, nowUnix, groupID,
			); err != nil {
				return CreateGroupResult{}, fmt.Errorf("update group after idempotent create: %w", err)
			}
		}

		if err := tx.Commit(ctx); err != nil {
			return CreateGroupResult{}, fmt.Errorf("commit idempotent create group: %w", err)
		}

		return CreateGroupResult{
			Created:        false,
			Accepted:       accepted,
			LastSeq:        newLastSeq,
			LastActivityAt: lastActivityAt,
			LimitReached:   s.isLimitReached(newLastSeq),
		}, nil
	}
}

// ListEvents returns up to limit persisted events with seq > afterSeq in a single snapshot query
// without modifying last_activity_at.
func (s *PostgresStore) ListEvents(ctx context.Context, groupID string, accessTokenHash []byte, afterSeq int64, limit int, known ...KnownPosition) (ListEventsResult, error) {
	if afterSeq < 0 {
		return ListEventsResult{}, errors.New("afterSeq must be >= 0")
	}
	if limit <= 0 {
		return ListEventsResult{}, errors.New("limit must be > 0")
	}
	knownPosition, err := validateKnownPosition(known)
	if err != nil {
		return ListEventsResult{}, err
	}

	nowUnix := s.now().UTC().Unix()

	rows, err := s.pool.Query(ctx,
		`WITH g AS (
			SELECT group_id, access_token_hash, last_seq, last_activity_at
			FROM groups
			WHERE group_id = $1
		)
		SELECT
			g.access_token_hash,
			g.last_seq,
			g.last_activity_at,
			CASE WHEN $3 = 0 THEN TRUE ELSE EXISTS (
				SELECT 1 FROM events
				WHERE group_id = g.group_id AND seq = $3
			) END,
			(SELECT seq_mark FROM events
			 WHERE group_id = g.group_id AND seq = $3),
			e.seq,
			e.event_id,
			e.protocol_version,
			e.seq_mark,
			e.iv,
			e.payload
		FROM g
		LEFT JOIN LATERAL (
			SELECT seq, event_id, protocol_version, seq_mark, iv, payload
			FROM events
			WHERE group_id = g.group_id AND seq > $2
			ORDER BY seq ASC
			LIMIT $4
		) e ON TRUE
		ORDER BY e.seq ASC`,
		groupID, afterSeq, knownPosition.Seq, limit+1,
	)
	if err != nil {
		return ListEventsResult{}, fmt.Errorf("query group events: %w", err)
	}
	defer rows.Close()

	var (
		found          bool
		lastSeq        int64
		lastActivityAt int64
		hasMore        bool
	)
	events := make([]Event, 0)

	for rows.Next() {
		var (
			rowHash           []byte
			rowLastSeq        int64
			rowLastActivityAt int64
			knownFound        bool
			knownSeqMark      []byte
			evSeq             *int64
			evID              *string
			evVersion         *int16
			evSeqMark         []byte
			evIV              []byte
			evPayload         []byte
		)
		if err := rows.Scan(
			&rowHash,
			&rowLastSeq,
			&rowLastActivityAt,
			&knownFound,
			&knownSeqMark,
			&evSeq,
			&evID,
			&evVersion,
			&evSeqMark,
			&evIV,
			&evPayload,
		); err != nil {
			return ListEventsResult{}, fmt.Errorf("scan group events: %w", err)
		}

		if !found {
			found = true
			if s.isExpired(rowLastActivityAt, nowUnix) || subtle.ConstantTimeCompare(rowHash, accessTokenHash) != 1 {
				return ListEventsResult{}, ErrGroupNotFound
			}
			if knownPosition.Seq > 0 && (!knownFound ||
				len(knownSeqMark) != SeqMarkBytes ||
				!bytes.Equal(knownSeqMark, knownPosition.SeqMark)) {
				return ListEventsResult{}, ErrHistoryConflict
			}
			lastSeq = rowLastSeq
			lastActivityAt = rowLastActivityAt
		}

		if evSeq == nil {
			continue
		}
		if len(events) == limit {
			hasMore = true
			break
		}
		if len(evSeqMark) != SeqMarkBytes {
			return ListEventsResult{}, fmt.Errorf("event %d has invalid seqMark", *evSeq)
		}
		events = append(events, Event{
			Seq:             *evSeq,
			EventID:         *evID,
			ProtocolVersion: int(*evVersion),
			SeqMark:         evSeqMark,
			IV:              evIV,
			Payload:         evPayload,
		})
	}
	if err := rows.Err(); err != nil {
		return ListEventsResult{}, fmt.Errorf("iterate group events: %w", err)
	}
	if !found {
		return ListEventsResult{}, ErrGroupNotFound
	}

	return ListEventsResult{
		Events:         events,
		LastSeq:        lastSeq,
		LastActivityAt: lastActivityAt,
		HasMore:        hasMore,
		LimitReached:   s.isLimitReached(lastSeq),
	}, nil
}

// AppendEvents atomically appends new events to an existing, non-expired group.
func (s *PostgresStore) AppendEvents(ctx context.Context, groupID string, accessTokenHash []byte, events []NewEvent, known ...KnownPosition) (AppendEventsResult, error) {
	if len(events) == 0 {
		return AppendEventsResult{}, errors.New("events must not be empty")
	}
	knownPosition, err := validateKnownPosition(known)
	if err != nil {
		return AppendEventsResult{}, err
	}

	nowUnix := s.now().UTC().Unix()

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return AppendEventsResult{}, fmt.Errorf("begin append events tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		storedHash     []byte
		lastSeq        int64
		lastActivityAt int64
	)
	err = tx.QueryRow(ctx,
		`SELECT access_token_hash, last_seq, last_activity_at
		 FROM groups
		 WHERE group_id = $1
		 FOR UPDATE`,
		groupID,
	).Scan(&storedHash, &lastSeq, &lastActivityAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return AppendEventsResult{}, ErrGroupNotFound
	}
	if err != nil {
		return AppendEventsResult{}, fmt.Errorf("query group: %w", err)
	}

	if s.isExpired(lastActivityAt, nowUnix) || subtle.ConstantTimeCompare(storedHash, accessTokenHash) != 1 {
		return AppendEventsResult{}, ErrGroupNotFound
	}

	if err := verifyPositionPostgres(ctx, tx, groupID, knownPosition); err != nil {
		return AppendEventsResult{}, err
	}

	accepted, newLastSeq, insertedAny, err := insertEventsIdempotentPG(ctx, tx, groupID, lastSeq, s.maxEvents, events)
	if err != nil {
		return AppendEventsResult{}, err
	}

	if insertedAny {
		lastActivityAt = nowUnix
		if _, err := tx.Exec(ctx,
			`UPDATE groups SET last_seq = $1, last_activity_at = $2 WHERE group_id = $3`,
			newLastSeq, nowUnix, groupID,
		); err != nil {
			return AppendEventsResult{}, fmt.Errorf("update group activity: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return AppendEventsResult{}, fmt.Errorf("commit append events: %w", err)
	}

	return AppendEventsResult{
		Accepted:       accepted,
		LastSeq:        newLastSeq,
		LastActivityAt: lastActivityAt,
		LimitReached:   s.isLimitReached(newLastSeq),
	}, nil
}

func verifyPositionPostgres(ctx context.Context, tx pgx.Tx, groupID string, known KnownPosition) error {
	if known.Seq == 0 {
		return nil
	}

	var storedSeqMark []byte
	err := tx.QueryRow(ctx,
		`SELECT seq_mark FROM events WHERE group_id = $1 AND seq = $2`,
		groupID, known.Seq,
	).Scan(&storedSeqMark)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrHistoryConflict
	}
	if err != nil {
		return fmt.Errorf("query known event position: %w", err)
	}
	if len(storedSeqMark) != SeqMarkBytes || !bytes.Equal(storedSeqMark, known.SeqMark) {
		return ErrHistoryConflict
	}
	return nil
}

// DeleteExpiredGroups deletes all groups past the inactivity TTL (cascading to their events).
func (s *PostgresStore) DeleteExpiredGroups(ctx context.Context) (int64, error) {
	ttlSec := s.ttlSeconds()
	if ttlSec <= 0 {
		return 0, nil
	}

	cutoff := s.now().UTC().Unix() - ttlSec
	tag, err := s.pool.Exec(ctx, `DELETE FROM groups WHERE last_activity_at < $1`, cutoff)
	if err != nil {
		return 0, fmt.Errorf("delete expired groups: %w", err)
	}
	return tag.RowsAffected(), nil
}

// Ping verifies database connectivity using SELECT 1.
func (s *PostgresStore) Ping(ctx context.Context) error {
	var ok int
	if err := s.pool.QueryRow(ctx, `SELECT 1`).Scan(&ok); err != nil {
		return fmt.Errorf("ping postgres: %w", err)
	}
	return nil
}

// Close releases all pooled PostgreSQL connections.
func (s *PostgresStore) Close() error {
	s.pool.Close()
	return nil
}

func insertEventsIdempotentPG(ctx context.Context, tx pgx.Tx, groupID string, lastSeq int64, maxEvents int64, events []NewEvent) ([]AcceptedEvent, int64, bool, error) {
	startLastSeq := lastSeq
	seqByEventID := make(map[string]int64, len(events))
	seqMarkByEventID := make(map[string][]byte, len(events))

	if startLastSeq > 0 {
		uniqueIDs := make([]string, 0, len(events))
		seenInput := make(map[string]struct{}, len(events))
		for _, ev := range events {
			if _, ok := seenInput[ev.EventID]; !ok {
				seenInput[ev.EventID] = struct{}{}
				uniqueIDs = append(uniqueIDs, ev.EventID)
			}
		}

		rows, err := tx.Query(ctx,
			`SELECT event_id, seq, seq_mark
			 FROM events
			 WHERE group_id = $1 AND event_id = ANY($2)`,
			groupID, uniqueIDs,
		)
		if err != nil {
			return nil, 0, false, fmt.Errorf("query existing events: %w", err)
		}
		for rows.Next() {
			var (
				eventID string
				seq     int64
				seqMark []byte
			)
			if err := rows.Scan(&eventID, &seq, &seqMark); err != nil {
				rows.Close()
				return nil, 0, false, fmt.Errorf("scan existing event: %w", err)
			}
			if len(seqMark) != SeqMarkBytes {
				rows.Close()
				return nil, 0, false, fmt.Errorf("event %q has invalid seqMark", eventID)
			}
			seqByEventID[eventID] = seq
			seqMarkByEventID[eventID] = append([]byte(nil), seqMark...)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, 0, false, fmt.Errorf("iterate existing events: %w", err)
		}
		rows.Close()
	}

	accepted := make([]AcceptedEvent, 0, len(events))
	seqs := make([]int64, 0, len(events))
	eventIDs := make([]string, 0, len(events))
	versions := make([]int16, 0, len(events))
	ivs := make([][]byte, 0, len(events))
	payloads := make([][]byte, 0, len(events))
	seqMarks := make([][]byte, 0, len(events))

	for _, ev := range events {
		if existingSeq, exists := seqByEventID[ev.EventID]; exists {
			accepted = append(accepted, AcceptedEvent{
				EventID: ev.EventID,
				Seq:     existingSeq,
				SeqMark: seqMarkByEventID[ev.EventID],
			})
			continue
		}
		if ev.ProtocolVersion < math.MinInt16 || ev.ProtocolVersion > math.MaxInt16 {
			return nil, 0, false, fmt.Errorf("protocol version %d out of smallint range", ev.ProtocolVersion)
		}

		lastSeq++
		seqByEventID[ev.EventID] = lastSeq
		seqMark, err := newSeqMark()
		if err != nil {
			return nil, 0, false, err
		}
		seqMarkByEventID[ev.EventID] = seqMark
		seqs = append(seqs, lastSeq)
		eventIDs = append(eventIDs, ev.EventID)
		versions = append(versions, int16(ev.ProtocolVersion))
		ivs = append(ivs, ev.IV)
		payloads = append(payloads, ev.Payload)
		seqMarks = append(seqMarks, seqMark)
		accepted = append(accepted, AcceptedEvent{
			EventID: ev.EventID,
			Seq:     lastSeq,
			SeqMark: seqMark,
		})
	}

	if maxEvents > 0 && len(seqs) > 0 && int64(len(seqs)) > maxEvents-startLastSeq {
		return nil, 0, false, ErrGroupEventLimitReached
	}

	if len(seqs) > 0 {
		if _, err := tx.Exec(ctx,
			`INSERT INTO events (group_id, seq, event_id, protocol_version, seq_mark, iv, payload)
			 SELECT $1, u.seq, u.event_id, u.protocol_version, u.seq_mark, u.iv, u.payload
			 FROM UNNEST($2::bigint[], $3::text[], $4::smallint[], $5::bytea[], $6::bytea[], $7::bytea[])
			   AS u(seq, event_id, protocol_version, seq_mark, iv, payload)`,
			groupID, seqs, eventIDs, versions, seqMarks, ivs, payloads,
		); err != nil {
			return nil, 0, false, fmt.Errorf("bulk insert events: %w", err)
		}
	}

	return accepted, lastSeq, len(seqs) > 0, nil
}
