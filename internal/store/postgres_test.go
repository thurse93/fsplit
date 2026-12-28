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

	runStoreContractTests(t, func(t *testing.T, ttl time.Duration, clk *fakeClock) storeTestEnv {
		t.Helper()

		ctx := context.Background()
		st, err := OpenPostgres(ctx, PostgresOptions{
			DSN: dsn,
			TTL: ttl,
			Now: clk.Now,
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
		}
	})
}
