package store

import (
	"bytes"
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const sqliteSchema = `
CREATE TABLE IF NOT EXISTS groups (
	group_id          TEXT    PRIMARY KEY,
	access_token_hash BLOB    NOT NULL,
	last_seq          INTEGER NOT NULL DEFAULT 0,
	created_at        INTEGER NOT NULL,
	last_activity_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_groups_last_activity
	ON groups (last_activity_at);

CREATE TABLE IF NOT EXISTS events (
	group_id         TEXT    NOT NULL,
	seq              INTEGER NOT NULL,
	event_id         TEXT    NOT NULL,
	protocol_version INTEGER NOT NULL,
	seq_mark    BLOB    NOT NULL CHECK (length(seq_mark) = 16),
	iv               BLOB    NOT NULL,
	payload          BLOB    NOT NULL,
	PRIMARY KEY (group_id, seq),
	UNIQUE (group_id, event_id),
	FOREIGN KEY (group_id) REFERENCES groups (group_id) ON DELETE CASCADE
);
`

// SQLiteOptions configures a SQLite-backed Store.
type SQLiteOptions struct {
	// Path is the SQLite database file path, or ":memory:" for an in-memory database.
	Path string
	// TTL is the inactivity duration after which groups expire. Zero disables expiration.
	TTL time.Duration
	// MaxEvents is the maximum number of stored events per group. Zero disables the limit.
	MaxEvents int
	// Now optionally overrides the clock used for timestamps and TTL checks.
	Now func() time.Time
}

func verifyPositionSQLite(ctx context.Context, tx *sql.Tx, groupID string, known KnownPosition) error {
	if known.Seq == 0 {
		return nil
	}

	var storedSeqMark []byte
	err := tx.QueryRowContext(ctx,
		`SELECT seq_mark FROM events WHERE group_id = ? AND seq = ?`,
		groupID, known.Seq,
	).Scan(&storedSeqMark)
	if errors.Is(err, sql.ErrNoRows) {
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

// SQLiteStore implements Store backed by a local SQLite database file.
type SQLiteStore struct {
	db        *sql.DB
	ttl       time.Duration
	maxEvents int64
	now       func() time.Time
}

// OpenSQLite opens (or creates) a SQLite database with WAL mode, foreign keys, busy timeout,
// and immediate write transactions applied to every pooled connection.
func OpenSQLite(ctx context.Context, opts SQLiteOptions) (*SQLiteStore, error) {
	if opts.Path == "" {
		return nil, errors.New("sqlite path must not be empty")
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

	inMemory := opts.Path == ":memory:"
	dsn, err := buildSQLiteDSN(opts.Path, inMemory)
	if err != nil {
		return nil, err
	}

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite database: %w", err)
	}

	if inMemory {
		// An in-memory database is bound to a single connection.
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	} else {
		// Allow concurrent readers alongside a single serialized writer in WAL mode.
		db.SetMaxOpenConns(4)
		db.SetMaxIdleConns(4)
	}

	// Open the first connection serially so WAL initialization completes before concurrent access.
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping sqlite database: %w", err)
	}

	if !inMemory {
		var journalMode string
		if err := db.QueryRowContext(ctx, `PRAGMA journal_mode`).Scan(&journalMode); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("verify sqlite journal_mode: %w", err)
		}
		if !strings.EqualFold(journalMode, "wal") {
			_ = db.Close()
			return nil, fmt.Errorf("unexpected sqlite journal_mode %q, want wal", journalMode)
		}
	}

	if _, err := db.ExecContext(ctx, sqliteSchema); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("initialize sqlite schema: %w", err)
	}

	return &SQLiteStore{
		db:        db,
		ttl:       opts.TTL,
		maxEvents: int64(opts.MaxEvents),
		now:       nowFn,
	}, nil
}

func buildSQLiteDSN(dbPath string, inMemory bool) (string, error) {
	// Per-connection pragmas must be passed via DSN so every new pooled connection inherits them.
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(ON)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Set("_txlock", "immediate")

	if inMemory {
		return "file::memory:?" + q.Encode(), nil
	}

	absPath, err := filepath.Abs(dbPath)
	if err != nil {
		return "", fmt.Errorf("resolve sqlite path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o750); err != nil {
		return "", fmt.Errorf("create sqlite parent directory: %w", err)
	}

	q.Add("_pragma", "journal_mode(WAL)")

	u := url.URL{
		Scheme:   "file",
		OmitHost: true,
		Path:     filepath.ToSlash(absPath),
		RawQuery: q.Encode(),
	}
	return u.String(), nil
}

func (s *SQLiteStore) ttlSeconds() int64 {
	return int64(s.ttl / time.Second)
}

func (s *SQLiteStore) isExpired(lastActivityAt, nowUnix int64) bool {
	ttlSec := s.ttlSeconds()
	if ttlSec <= 0 {
		return false
	}
	return nowUnix-lastActivityAt > ttlSec
}

func (s *SQLiteStore) isLimitReached(lastSeq int64) bool {
	return s.maxEvents > 0 && lastSeq >= s.maxEvents
}

// CreateGroup atomically creates a group with its initial events or idempotently retries an interrupted creation.
func (s *SQLiteStore) CreateGroup(ctx context.Context, groupID string, accessTokenHash []byte, events []NewEvent) (CreateGroupResult, error) {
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

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return CreateGroupResult{}, fmt.Errorf("begin create group tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		storedHash     []byte
		lastSeq        int64
		lastActivityAt int64
	)
	err = tx.QueryRowContext(ctx,
		`SELECT access_token_hash, last_seq, last_activity_at FROM groups WHERE group_id = ?`,
		groupID,
	).Scan(&storedHash, &lastSeq, &lastActivityAt)

	switch {
	case errors.Is(err, sql.ErrNoRows):
		// Group does not exist yet; proceed with creation below.
	case err != nil:
		return CreateGroupResult{}, fmt.Errorf("query existing group: %w", err)
	default:
		if s.isExpired(lastActivityAt, nowUnix) {
			// Treat an expired group identically to one already removed by the cleanup worker.
			if _, err := tx.ExecContext(ctx, `DELETE FROM groups WHERE group_id = ?`, groupID); err != nil {
				return CreateGroupResult{}, fmt.Errorf("purge expired group before create: %w", err)
			}
		} else {
			if subtle.ConstantTimeCompare(storedHash, accessTokenHash) != 1 {
				return CreateGroupResult{}, ErrGroupConflict
			}

			var firstEventID string
			if err := tx.QueryRowContext(ctx,
				`SELECT event_id FROM events WHERE group_id = ? AND seq = 1`,
				groupID,
			).Scan(&firstEventID); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return CreateGroupResult{}, ErrGroupConflict
				}
				return CreateGroupResult{}, fmt.Errorf("query initial event: %w", err)
			}
			if firstEventID != events[0].EventID {
				return CreateGroupResult{}, ErrGroupConflict
			}

			accepted, newLastSeq, insertedAny, err := insertEventsIdempotent(ctx, tx, groupID, lastSeq, s.maxEvents, events)
			if err != nil {
				return CreateGroupResult{}, err
			}
			if insertedAny {
				lastActivityAt = nowUnix
				if _, err := tx.ExecContext(ctx,
					`UPDATE groups SET last_seq = ?, last_activity_at = ? WHERE group_id = ?`,
					newLastSeq, nowUnix, groupID,
				); err != nil {
					return CreateGroupResult{}, fmt.Errorf("update group after idempotent create: %w", err)
				}
			}

			if err := tx.Commit(); err != nil {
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

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO groups (group_id, access_token_hash, last_seq, created_at, last_activity_at) VALUES (?, ?, 0, ?, ?)`,
		groupID, accessTokenHash, nowUnix, nowUnix,
	); err != nil {
		return CreateGroupResult{}, fmt.Errorf("insert group: %w", err)
	}

	accepted, newLastSeq, _, err := insertEventsIdempotent(ctx, tx, groupID, 0, s.maxEvents, events)
	if err != nil {
		return CreateGroupResult{}, err
	}

	if _, err := tx.ExecContext(ctx,
		`UPDATE groups SET last_seq = ? WHERE group_id = ?`,
		newLastSeq, groupID,
	); err != nil {
		return CreateGroupResult{}, fmt.Errorf("update initial last_seq: %w", err)
	}

	if err := tx.Commit(); err != nil {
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

// ListEvents returns up to limit persisted events with seq > afterSeq without modifying last_activity_at.
func (s *SQLiteStore) ListEvents(ctx context.Context, groupID string, accessTokenHash []byte, afterSeq int64, limit int, known ...KnownPosition) (ListEventsResult, error) {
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

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ListEventsResult{}, fmt.Errorf("begin list events tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		storedHash     []byte
		lastSeq        int64
		lastActivityAt int64
	)
	err = tx.QueryRowContext(ctx,
		`SELECT access_token_hash, last_seq, last_activity_at FROM groups WHERE group_id = ?`,
		groupID,
	).Scan(&storedHash, &lastSeq, &lastActivityAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ListEventsResult{}, ErrGroupNotFound
	}
	if err != nil {
		return ListEventsResult{}, fmt.Errorf("query group: %w", err)
	}

	if s.isExpired(lastActivityAt, nowUnix) || subtle.ConstantTimeCompare(storedHash, accessTokenHash) != 1 {
		return ListEventsResult{}, ErrGroupNotFound
	}

	if err := verifyPositionSQLite(ctx, tx, groupID, knownPosition); err != nil {
		return ListEventsResult{}, err
	}

	rows, err := tx.QueryContext(ctx,
		`SELECT seq, event_id, protocol_version, seq_mark, iv, payload
		 FROM events
		 WHERE group_id = ? AND seq > ?
		 ORDER BY seq ASC
		 LIMIT ?`,
		groupID, afterSeq, limit+1,
	)
	if err != nil {
		return ListEventsResult{}, fmt.Errorf("query events: %w", err)
	}
	defer rows.Close()

	events := make([]Event, 0)
	hasMore := false
	for rows.Next() {
		if len(events) == limit {
			hasMore = true
			break
		}
		var ev Event
		if err := rows.Scan(&ev.Seq, &ev.EventID, &ev.ProtocolVersion, &ev.SeqMark, &ev.IV, &ev.Payload); err != nil {
			return ListEventsResult{}, fmt.Errorf("scan event: %w", err)
		}
		if len(ev.SeqMark) != SeqMarkBytes {
			return ListEventsResult{}, fmt.Errorf("event %d has invalid seqMark", ev.Seq)
		}
		events = append(events, ev)
	}
	if err := rows.Err(); err != nil {
		return ListEventsResult{}, fmt.Errorf("iterate events: %w", err)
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
func (s *SQLiteStore) AppendEvents(ctx context.Context, groupID string, accessTokenHash []byte, events []NewEvent, known ...KnownPosition) (AppendEventsResult, error) {
	if len(events) == 0 {
		return AppendEventsResult{}, errors.New("events must not be empty")
	}
	knownPosition, err := validateKnownPosition(known)
	if err != nil {
		return AppendEventsResult{}, err
	}

	nowUnix := s.now().UTC().Unix()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AppendEventsResult{}, fmt.Errorf("begin append events tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		storedHash     []byte
		lastSeq        int64
		lastActivityAt int64
	)
	err = tx.QueryRowContext(ctx,
		`SELECT access_token_hash, last_seq, last_activity_at FROM groups WHERE group_id = ?`,
		groupID,
	).Scan(&storedHash, &lastSeq, &lastActivityAt)
	if errors.Is(err, sql.ErrNoRows) {
		return AppendEventsResult{}, ErrGroupNotFound
	}
	if err != nil {
		return AppendEventsResult{}, fmt.Errorf("query group: %w", err)
	}

	if s.isExpired(lastActivityAt, nowUnix) || subtle.ConstantTimeCompare(storedHash, accessTokenHash) != 1 {
		return AppendEventsResult{}, ErrGroupNotFound
	}

	if err := verifyPositionSQLite(ctx, tx, groupID, knownPosition); err != nil {
		return AppendEventsResult{}, err
	}

	accepted, newLastSeq, insertedAny, err := insertEventsIdempotent(ctx, tx, groupID, lastSeq, s.maxEvents, events)
	if err != nil {
		return AppendEventsResult{}, err
	}

	if insertedAny {
		lastActivityAt = nowUnix
		if _, err := tx.ExecContext(ctx,
			`UPDATE groups SET last_seq = ?, last_activity_at = ? WHERE group_id = ?`,
			newLastSeq, nowUnix, groupID,
		); err != nil {
			return AppendEventsResult{}, fmt.Errorf("update group activity: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return AppendEventsResult{}, fmt.Errorf("commit append events: %w", err)
	}

	return AppendEventsResult{
		Accepted:       accepted,
		LastSeq:        newLastSeq,
		LastActivityAt: lastActivityAt,
		LimitReached:   s.isLimitReached(newLastSeq),
	}, nil
}

// DeleteExpiredGroups deletes all groups past the inactivity TTL (cascading to their events).
func (s *SQLiteStore) DeleteExpiredGroups(ctx context.Context) (int64, error) {
	ttlSec := s.ttlSeconds()
	if ttlSec <= 0 {
		return 0, nil
	}

	cutoff := s.now().UTC().Unix() - ttlSec
	res, err := s.db.ExecContext(ctx, `DELETE FROM groups WHERE last_activity_at < ?`, cutoff)
	if err != nil {
		return 0, fmt.Errorf("delete expired groups: %w", err)
	}
	deleted, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("count deleted expired groups: %w", err)
	}
	return deleted, nil
}

// Ping verifies database connectivity using SELECT 1.
func (s *SQLiteStore) Ping(ctx context.Context) error {
	var ok int
	if err := s.db.QueryRowContext(ctx, `SELECT 1`).Scan(&ok); err != nil {
		return fmt.Errorf("ping sqlite: %w", err)
	}
	return nil
}

// Close closes the underlying SQLite connection pool.
func (s *SQLiteStore) Close() error {
	return s.db.Close()
}

func insertEventsIdempotent(ctx context.Context, tx *sql.Tx, groupID string, lastSeq int64, maxEvents int64, events []NewEvent) ([]AcceptedEvent, int64, bool, error) {
	startLastSeq := lastSeq
	seqByEventID := make(map[string]int64, len(events))
	seqMarkByEventID := make(map[string][]byte, len(events))

	if startLastSeq > 0 {
		seenInput := make(map[string]struct{}, len(events))
		for _, ev := range events {
			if _, ok := seenInput[ev.EventID]; ok {
				continue
			}
			seenInput[ev.EventID] = struct{}{}

			var (
				existingSeq     int64
				existingSeqMark []byte
			)
			err := tx.QueryRowContext(ctx,
				`SELECT seq, seq_mark FROM events WHERE group_id = ? AND event_id = ?`,
				groupID, ev.EventID,
			).Scan(&existingSeq, &existingSeqMark)
			switch {
			case err == nil:
				if len(existingSeqMark) != SeqMarkBytes {
					return nil, 0, false, fmt.Errorf("event %q has invalid seqMark", ev.EventID)
				}
				seqByEventID[ev.EventID] = existingSeq
				// Copies keep the returned marker independent from driver-owned buffers.
				seqMarkByEventID[ev.EventID] = append([]byte(nil), existingSeqMark...)
			case !errors.Is(err, sql.ErrNoRows):
				return nil, 0, false, fmt.Errorf("check existing event %q: %w", ev.EventID, err)
			}
		}
	}

	type pendingInsert struct {
		seq     int64
		ev      NewEvent
		seqMark []byte
	}

	accepted := make([]AcceptedEvent, 0, len(events))
	toInsert := make([]pendingInsert, 0, len(events))

	for _, ev := range events {
		if existingSeq, exists := seqByEventID[ev.EventID]; exists {
			accepted = append(accepted, AcceptedEvent{
				EventID: ev.EventID,
				Seq:     existingSeq,
				SeqMark: seqMarkByEventID[ev.EventID],
			})
			continue
		}

		lastSeq++
		seqByEventID[ev.EventID] = lastSeq
		seqMark, err := newSeqMark()
		if err != nil {
			return nil, 0, false, err
		}
		seqMarkByEventID[ev.EventID] = seqMark
		toInsert = append(toInsert, pendingInsert{
			seq:     lastSeq,
			ev:      ev,
			seqMark: seqMark,
		})
		accepted = append(accepted, AcceptedEvent{
			EventID: ev.EventID,
			Seq:     lastSeq,
			SeqMark: seqMark,
		})
	}

	if maxEvents > 0 && len(toInsert) > 0 && int64(len(toInsert)) > maxEvents-startLastSeq {
		return nil, 0, false, ErrGroupEventLimitReached
	}

	for _, item := range toInsert {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO events (group_id, seq, event_id, protocol_version, seq_mark, iv, payload) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			groupID, item.seq, item.ev.EventID, item.ev.ProtocolVersion, item.seqMark, item.ev.IV, item.ev.Payload,
		); err != nil {
			return nil, 0, false, fmt.Errorf("insert event %q: %w", item.ev.EventID, err)
		}
	}

	return accepted, lastSeq, len(toInsert) > 0, nil
}
