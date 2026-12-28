package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func openTestSQLite(t *testing.T, ttl time.Duration, clk *fakeClock) *SQLiteStore {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "nested", "fsplit.db")
	st, err := OpenSQLite(context.Background(), SQLiteOptions{
		Path: dbPath,
		TTL:  ttl,
		Now:  clk.Now,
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

func TestSQLiteStoreContract(t *testing.T) {
	runStoreContractTests(t, func(t *testing.T, ttl time.Duration, clk *fakeClock) storeTestEnv {
		t.Helper()
		st := openTestSQLite(t, ttl, clk)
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
		}
	})
}

func TestSQLitePragmasAndWALAcrossPoolConnections(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, time.Hour, clk)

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
