package store

import (
	"bytes"
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func openTestSQLite(t *testing.T, opts storeFactoryOptions) *SQLiteStore {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "nested", "fsplit.db")
	st, err := OpenSQLite(context.Background(), SQLiteOptions{
		Path:      dbPath,
		TTL:       opts.TTL,
		MaxEvents: opts.MaxEvents,
		Now:       opts.Clock.Now,
	})
	if err != nil {
		t.Fatalf("OpenSQLite() error = %v", err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})
	return st
}

func TestOpenSQLiteValidationErrors(t *testing.T) {
	t.Parallel()

	ctx := context.Background()

	if _, err := OpenSQLite(ctx, SQLiteOptions{Path: ""}); err == nil {
		t.Fatalf("OpenSQLite(empty path) error = nil, want error")
	}
	if _, err := OpenSQLite(ctx, SQLiteOptions{
		Path: ":memory:",
		TTL:  -time.Second,
	}); err == nil {
		t.Fatalf("OpenSQLite(negative TTL) error = nil, want error")
	}
	if _, err := OpenSQLite(ctx, SQLiteOptions{
		Path: ":memory:",
		TTL:  500 * time.Millisecond,
	}); err == nil {
		t.Fatalf("OpenSQLite(sub-second TTL) error = nil, want error")
	}
	_, err := OpenSQLite(ctx, SQLiteOptions{
		Path:      ":memory:",
		MaxEvents: -1,
	})
	if err == nil {
		t.Fatalf("OpenSQLite(negative MaxEvents) error = nil, want error")
	}
	if !strings.Contains(err.Error(), "maxEvents") {
		t.Fatalf("OpenSQLite(negative MaxEvents) error = %q, want substring %q", err.Error(), "maxEvents")
	}
}

func TestSQLiteStoreContract(t *testing.T) {
	runStoreContractTests(t, func(t *testing.T, opts storeFactoryOptions) storeTestEnv {
		t.Helper()
		st := openTestSQLite(t, opts)
		return storeTestEnv{
			store: st,
			queryLastActivity: func(t *testing.T, groupID string) int64 {
				t.Helper()
				var ts int64
				if err := st.db.QueryRowContext(context.Background(), `SELECT last_activity_at FROM groups WHERE group_id = ?`, groupID).Scan(&ts); err != nil {
					t.Fatalf("query last_activity_at error = %v", err)
				}
				return ts
			},
			countEvents: func(t *testing.T, groupID string) int {
				t.Helper()
				var count int
				if err := st.db.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM events WHERE group_id = ?`, groupID).Scan(&count); err != nil {
					t.Fatalf("count events error = %v", err)
				}
				return count
			},
			resetGroup: func(t *testing.T, groupID string) {
				t.Helper()
				tx, err := st.db.BeginTx(context.Background(), nil)
				if err != nil {
					t.Fatalf("begin group reset: %v", err)
				}
				if _, err := tx.Exec(`DELETE FROM events WHERE group_id = ?`, groupID); err != nil {
					_ = tx.Rollback()
					t.Fatalf("delete events for group reset: %v", err)
				}
				if _, err := tx.Exec(`UPDATE groups SET last_seq = 0 WHERE group_id = ?`, groupID); err != nil {
					_ = tx.Rollback()
					t.Fatalf("reset group sequence: %v", err)
				}
				if err := tx.Commit(); err != nil {
					t.Fatalf("commit group reset: %v", err)
				}
			},
		}
	})
}

func TestSQLitePragmasAndWALAcrossPoolConnections(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, storeFactoryOptions{TTL: time.Hour, Clock: clk})

	// Hold two distinct pooled connections open concurrently to ensure DSN pragmas apply to all connections.
	conn1, err := st.db.Conn(ctx)
	if err != nil {
		t.Fatalf("Conn(1) error = %v", err)
	}
	defer conn1.Close()

	conn2, err := st.db.Conn(ctx)
	if err != nil {
		t.Fatalf("Conn(2) error = %v", err)
	}
	defer conn2.Close()

	for i, conn := range []*struct {
		name string
		fn   func(string) (string, error)
	}{
		{
			name: "conn1",
			fn: func(q string) (string, error) {
				var v string
				return v, conn1.QueryRowContext(ctx, q).Scan(&v)
			},
		},
		{
			name: "conn2",
			fn: func(q string) (string, error) {
				var v string
				return v, conn2.QueryRowContext(ctx, q).Scan(&v)
			},
		},
	} {
		mode, err := conn.fn(`PRAGMA journal_mode`)
		if err != nil {
			t.Fatalf("%s PRAGMA journal_mode error = %v", conn.name, err)
		}
		if !strings.EqualFold(mode, "wal") {
			t.Fatalf("%s journal_mode = %q, want wal", conn.name, mode)
		}

		fk, err := conn.fn(`PRAGMA foreign_keys`)
		if err != nil {
			t.Fatalf("%s PRAGMA foreign_keys error = %v", conn.name, err)
		}
		if fk != "1" {
			t.Fatalf("%s foreign_keys = %q, want 1", conn.name, fk)
		}

		bt, err := conn.fn(`PRAGMA busy_timeout`)
		if err != nil {
			t.Fatalf("%s PRAGMA busy_timeout error = %v", conn.name, err)
		}
		if bt != "5000" {
			t.Fatalf("%s busy_timeout = %q, want 5000 (index %d)", conn.name, bt, i)
		}
	}

	if err := st.Ping(ctx); err != nil {
		t.Fatalf("Ping() error = %v", err)
	}
}

func TestSQLiteEventBinaryStorageSchema(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, storeFactoryOptions{TTL: time.Hour, Clock: clk})

	// Verify declared column types in the SQLite schema.
	rows, err := st.db.QueryContext(ctx, `PRAGMA table_info(events)`)
	if err != nil {
		t.Fatalf("PRAGMA table_info(events) error = %v", err)
	}
	defer rows.Close()

	colTypes := make(map[string]string)
	for rows.Next() {
		var (
			cid       int
			name      string
			colType   string
			notNull   int
			dfltValue any
			pk        int
		)
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dfltValue, &pk); err != nil {
			t.Fatalf("scan table_info: %v", err)
		}
		colTypes[name] = strings.ToUpper(colType)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate table_info: %v", err)
	}

	if colTypes["iv"] != "BLOB" {
		t.Fatalf("events.iv declared type = %q, want BLOB", colTypes["iv"])
	}
	if colTypes["payload"] != "BLOB" {
		t.Fatalf("events.payload declared type = %q, want BLOB", colTypes["payload"])
	}
	if colTypes["seq_mark"] != "BLOB" {
		t.Fatalf("events.seq_mark declared type = %q, want BLOB", colTypes["seq_mark"])
	}

	// Verify actual stored SQLite storage classes and exact byte lengths.
	token := testTokenHash("blob-token")
	iv := []byte{0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0xfc, 0xfd, 0xfe, 0xff}
	payload := []byte{0x00, 0xff, 0xbe, 0xef, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0, 0xb0, 0xc0, 0xd0}

	if _, err := st.CreateGroup(ctx, "grp-blob", token, []NewEvent{
		{EventID: "ev-blob", ProtocolVersion: 1, IV: iv, Payload: payload},
	}); err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}

	var (
		ivType      string
		payloadType string
		seqMarkLen  int
		ivLen       int
		payloadLen  int
	)
	if err := st.db.QueryRowContext(ctx,
		`SELECT typeof(iv), typeof(payload), length(seq_mark), length(iv), length(payload)
		 FROM events
		 WHERE group_id = ? AND seq = 1`,
		"grp-blob",
	).Scan(&ivType, &payloadType, &seqMarkLen, &ivLen, &payloadLen); err != nil {
		t.Fatalf("query stored event storage class: %v", err)
	}

	if ivType != "blob" {
		t.Fatalf("typeof(iv) = %q, want blob", ivType)
	}
	if payloadType != "blob" {
		t.Fatalf("typeof(payload) = %q, want blob", payloadType)
	}
	if ivLen != len(iv) {
		t.Fatalf("length(iv) = %d, want %d", ivLen, len(iv))
	}
	if payloadLen != len(payload) {
		t.Fatalf("length(payload) = %d, want %d", payloadLen, len(payload))
	}
	if seqMarkLen != SeqMarkBytes {
		t.Fatalf("length(seq_mark) = %d, want %d", seqMarkLen, SeqMarkBytes)
	}

	listed, err := st.ListEvents(ctx, "grp-blob", token, 0, 10, KnownPosition{})
	if err != nil {
		t.Fatalf("ListEvents() error = %v", err)
	}
	if len(listed.Events) != 1 || !bytes.Equal(listed.Events[0].IV, iv) || !bytes.Equal(listed.Events[0].Payload, payload) {
		t.Fatalf("listed event mismatch: got %+v", listed.Events)
	}
}
