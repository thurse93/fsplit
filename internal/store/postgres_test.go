package store

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

func TestOpenPostgresValidationErrors(t *testing.T) {
	t.Parallel()

	ctx := context.Background()

	if _, err := OpenPostgres(ctx, PostgresOptions{DSN: "   "}); err == nil {
		t.Fatalf("OpenPostgres(empty DSN) error = nil, want error")
	}
	if _, err := OpenPostgres(ctx, PostgresOptions{
		DSN: "postgres://fsplit@localhost:5432/fsplit",
		TTL: -time.Second,
	}); err == nil {
		t.Fatalf("OpenPostgres(negative TTL) error = nil, want error")
	}
	if _, err := OpenPostgres(ctx, PostgresOptions{
		DSN: "postgres://fsplit@localhost:5432/fsplit",
		TTL: 500 * time.Millisecond,
	}); err == nil {
		t.Fatalf("OpenPostgres(sub-second TTL) error = nil, want error")
	}
	if _, err := OpenPostgres(ctx, PostgresOptions{
		DSN:       "postgres://fsplit@localhost:5432/fsplit",
		MaxEvents: -1,
	}); err == nil || !strings.Contains(err.Error(), "maxEvents") {
		t.Fatalf("OpenPostgres(negative MaxEvents) error = %v, want error containing %q", err, "maxEvents")
	}

	_, err := OpenPostgres(ctx, PostgresOptions{
		DSN: "postgres://fsplit:supersecretpw@localhost:badport/fsplit",
	})
	if err == nil {
		t.Fatalf("OpenPostgres(invalid DSN) error = nil, want error")
	}
	if strings.Contains(err.Error(), "supersecretpw") || strings.Contains(err.Error(), "badport") {
		t.Fatalf("OpenPostgres(invalid DSN) leaked DSN details in error: %q", err.Error())
	}
}

func TestPostgresStoreContract(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("FSPLIT_TEST_POSTGRES_DSN"))
	if dsn == "" {
		t.Skip("FSPLIT_TEST_POSTGRES_DSN is not set; skipping PostgreSQL store contract tests")
	}

	runStoreContractTests(t, func(t *testing.T, opts storeFactoryOptions) storeTestEnv {
		t.Helper()

		ctx := context.Background()
		st, err := OpenPostgres(ctx, PostgresOptions{
			DSN:       dsn,
			TTL:       opts.TTL,
			MaxEvents: opts.MaxEvents,
			Now:       opts.Clock.Now,
		})
		if err != nil {
			t.Fatalf("OpenPostgres() error = %v", err)
		}

		// Isolate each contract subtest cleanly without requiring CREATE SCHEMA privileges.
		if _, err := st.pool.Exec(ctx, `DELETE FROM groups`); err != nil {
			_ = st.Close()
			t.Fatalf("reset postgres tables before test: %v", err)
		}

		t.Cleanup(func() {
			if _, err := st.pool.Exec(context.Background(), `DELETE FROM groups`); err != nil {
				t.Errorf("cleanup postgres tables: %v", err)
			}
			if err := st.Close(); err != nil {
				t.Errorf("Close() error = %v", err)
			}
		})

		return storeTestEnv{
			store: st,
			queryLastActivity: func(t *testing.T, groupID string) int64 {
				t.Helper()
				var ts int64
				if err := st.pool.QueryRow(context.Background(), `SELECT last_activity_at FROM groups WHERE group_id = $1`, groupID).Scan(&ts); err != nil {
					t.Fatalf("query last_activity_at error = %v", err)
				}
				return ts
			},
			countEvents: func(t *testing.T, groupID string) int {
				t.Helper()
				var count int
				if err := st.pool.QueryRow(context.Background(), `SELECT COUNT(*) FROM events WHERE group_id = $1`, groupID).Scan(&count); err != nil {
					t.Fatalf("count events error = %v", err)
				}
				return count
			},
			resetGroup: func(t *testing.T, groupID string) {
				t.Helper()
				tx, err := st.pool.Begin(context.Background())
				if err != nil {
					t.Fatalf("begin group reset: %v", err)
				}
				if _, err := tx.Exec(context.Background(), `DELETE FROM events WHERE group_id = $1`, groupID); err != nil {
					_ = tx.Rollback(context.Background())
					t.Fatalf("delete events for group reset: %v", err)
				}
				if _, err := tx.Exec(context.Background(), `UPDATE groups SET last_seq = 0 WHERE group_id = $1`, groupID); err != nil {
					_ = tx.Rollback(context.Background())
					t.Fatalf("reset group sequence: %v", err)
				}
				if err := tx.Commit(context.Background()); err != nil {
					t.Fatalf("commit group reset: %v", err)
				}
			},
		}
	})
}

func TestPostgresSchemaHardening(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("FSPLIT_TEST_POSTGRES_DSN"))
	if dsn == "" {
		t.Skip("FSPLIT_TEST_POSTGRES_DSN is not set; skipping PostgreSQL schema hardening checks")
	}

	ctx := context.Background()
	st, err := OpenPostgres(ctx, PostgresOptions{
		DSN: dsn,
		TTL: time.Hour,
	})
	if err != nil {
		t.Fatalf("OpenPostgres() error = %v", err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})

	type pgColumnInfo struct {
		attNum    int16
		dataType  string
		storage   string
		collation string
	}

	loadColumns := func(table string) map[string]pgColumnInfo {
		t.Helper()
		rows, err := st.pool.Query(ctx,
			`SELECT
				a.attnum,
				a.attname,
				format_type(a.atttypid, a.atttypmod),
				a.attstorage::text,
				COALESCE(c.collname, '')
			 FROM pg_attribute a
			 LEFT JOIN pg_collation c ON c.oid = a.attcollation
			 WHERE a.attrelid = $1::regclass
			   AND a.attnum > 0
			   AND NOT a.attisdropped`,
			table,
		)
		if err != nil {
			t.Fatalf("query pg_attribute for %s: %v", table, err)
		}
		defer rows.Close()

		cols := make(map[string]pgColumnInfo)
		for rows.Next() {
			var (
				name string
				info pgColumnInfo
			)
			if err := rows.Scan(&info.attNum, &name, &info.dataType, &info.storage, &info.collation); err != nil {
				t.Fatalf("scan pg_attribute for %s: %v", table, err)
			}
			cols[name] = info
		}
		if err := rows.Err(); err != nil {
			t.Fatalf("iterate pg_attribute for %s: %v", table, err)
		}
		return cols
	}

	// Verify groups table types, collation, and alignment order.
	groupCols := loadColumns("groups")
	if groupCols["last_seq"].dataType != "bigint" ||
		groupCols["created_at"].dataType != "bigint" ||
		groupCols["last_activity_at"].dataType != "bigint" {
		t.Fatalf("groups timestamp/seq column types = %+v, want bigint", groupCols)
	}
	if groupCols["group_id"].dataType != "text" || groupCols["group_id"].collation != "C" {
		t.Fatalf("groups.group_id = %+v, want text COLLATE \"C\"", groupCols["group_id"])
	}
	if groupCols["access_token_hash"].dataType != "bytea" {
		t.Fatalf("groups.access_token_hash = %+v, want bytea", groupCols["access_token_hash"])
	}
	if !(groupCols["last_seq"].attNum < groupCols["group_id"].attNum &&
		groupCols["created_at"].attNum < groupCols["group_id"].attNum &&
		groupCols["last_activity_at"].attNum < groupCols["group_id"].attNum) {
		t.Fatalf("groups fixed-width bigint columns should precede variable-width columns: %+v", groupCols)
	}

	// Verify events table types, STORAGE EXTERNAL, COLLATE "C", and alignment order.
	eventCols := loadColumns("events")
	if eventCols["seq"].dataType != "bigint" {
		t.Fatalf("events.seq = %+v, want bigint", eventCols["seq"])
	}
	if eventCols["protocol_version"].dataType != "smallint" {
		t.Fatalf("events.protocol_version = %+v, want smallint", eventCols["protocol_version"])
	}
	if eventCols["group_id"].dataType != "text" || eventCols["group_id"].collation != "C" {
		t.Fatalf("events.group_id = %+v, want text COLLATE \"C\"", eventCols["group_id"])
	}
	if eventCols["event_id"].dataType != "text" || eventCols["event_id"].collation != "C" {
		t.Fatalf("events.event_id = %+v, want text COLLATE \"C\"", eventCols["event_id"])
	}
	if eventCols["seq_mark"].dataType != "bytea" {
		t.Fatalf("events.seq_mark = %+v, want bytea", eventCols["seq_mark"])
	}
	if eventCols["iv"].dataType != "bytea" {
		t.Fatalf("events.iv = %+v, want bytea", eventCols["iv"])
	}
	if eventCols["payload"].dataType != "bytea" || eventCols["payload"].storage != "e" {
		t.Fatalf("events.payload = %+v, want bytea with attstorage='e' (EXTERNAL)", eventCols["payload"])
	}
	if !(eventCols["seq"].attNum < eventCols["group_id"].attNum &&
		eventCols["protocol_version"].attNum < eventCols["group_id"].attNum) {
		t.Fatalf("events fixed-width columns should precede variable-width columns: %+v", eventCols)
	}
	var hasSeqMarkLengthConstraint bool
	if err := st.pool.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1 FROM pg_constraint
			WHERE conrelid = 'events'::regclass
			  AND conname = 'events_seq_mark_size'
		)`,
	).Scan(&hasSeqMarkLengthConstraint); err != nil {
		t.Fatalf("query seqMark constraint: %v", err)
	}
	if !hasSeqMarkLengthConstraint {
		t.Fatal("events table is missing the 16-byte seqMark constraint")
	}

	// Verify covering unique index UNIQUE (group_id, event_id) INCLUDE (seq).
	var (
		nKeyAtts int16
		nAtts    int16
		indexDef string
	)
	if err := st.pool.QueryRow(ctx,
		`SELECT i.indnkeyatts, i.indnatts, pg_get_indexdef(i.indexrelid)
		 FROM pg_index i
		 WHERE i.indrelid = 'events'::regclass
		   AND i.indisunique
		   AND NOT i.indisprimary`,
	).Scan(&nKeyAtts, &nAtts, &indexDef); err != nil {
		t.Fatalf("query covering unique index on events: %v", err)
	}

	if nKeyAtts != 2 || nAtts != 3 {
		t.Fatalf("events unique index key/total columns = (%d, %d), want (2, 3); def = %s", nKeyAtts, nAtts, indexDef)
	}
	if !strings.Contains(indexDef, "(group_id, event_id) INCLUDE (seq)") {
		t.Fatalf("events unique index definition = %q, want covering (group_id, event_id) INCLUDE (seq)", indexDef)
	}
}
