package store

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(start time.Time) *fakeClock {
	return &fakeClock{now: start.UTC()}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func testTokenHash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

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

func TestCreateGroupIdempotencyAndConflict(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, 24*time.Hour, clk)

	tokenA := testTokenHash("token-a")
	tokenB := testTokenHash("token-b")

	ev1 := NewEvent{EventID: "ev-1", ProtocolVersion: 1, IV: "iv-1", Payload: "payload-1"}
	ev2 := NewEvent{EventID: "ev-2", ProtocolVersion: 1, IV: "iv-2", Payload: "payload-2"}

	res, err := st.CreateGroup(ctx, "grp-1", tokenA, []NewEvent{ev1})
	if err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}
	if !res.Created || res.LastSeq != 1 || len(res.Accepted) != 1 || res.Accepted[0].Seq != 1 {
		t.Fatalf("CreateGroup() = %+v, want Created=true LastSeq=1", res)
	}

	// Idempotent retry with the same token and initial event plus a second event.
	retryRes, err := st.CreateGroup(ctx, "grp-1", tokenA, []NewEvent{ev1, ev2})
	if err != nil {
		t.Fatalf("CreateGroup(retry) error = %v", err)
	}
	if retryRes.Created {
		t.Fatalf("retry Created = true, want false")
	}
	if retryRes.LastSeq != 2 {
		t.Fatalf("retry LastSeq = %d, want 2", retryRes.LastSeq)
	}
	if len(retryRes.Accepted) != 2 || retryRes.Accepted[0].Seq != 1 || retryRes.Accepted[1].Seq != 2 {
		t.Fatalf("retry Accepted = %+v, want seq 1 and 2", retryRes.Accepted)
	}

	// Conflict with wrong token.
	if _, err := st.CreateGroup(ctx, "grp-1", tokenB, []NewEvent{ev1}); !errors.Is(err, ErrGroupConflict) {
		t.Fatalf("CreateGroup(wrong token) err = %v, want ErrGroupConflict", err)
	}

	// Conflict with wrong initial event ID.
	if _, err := st.CreateGroup(ctx, "grp-1", tokenA, []NewEvent{ev2}); !errors.Is(err, ErrGroupConflict) {
		t.Fatalf("CreateGroup(wrong initial event) err = %v, want ErrGroupConflict", err)
	}
}

func TestListEventsPaginationAndAuth(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, 24*time.Hour, clk)

	token := testTokenHash("secret-token")
	wrongToken := testTokenHash("wrong-token")

	initial := []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
		{EventID: "e2", ProtocolVersion: 1, IV: "iv2", Payload: "p2"},
		{EventID: "e3", ProtocolVersion: 1, IV: "iv3", Payload: "p3"},
	}
	if _, err := st.CreateGroup(ctx, "grp-page", token, initial); err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}

	// Anti-enumeration: unknown group and wrong token both return ErrGroupNotFound.
	if _, err := st.ListEvents(ctx, "missing", token, 0, 10); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("ListEvents(missing) err = %v, want ErrGroupNotFound", err)
	}
	if _, err := st.ListEvents(ctx, "grp-page", wrongToken, 0, 10); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("ListEvents(wrong token) err = %v, want ErrGroupNotFound", err)
	}

	// First page of size 2.
	p1, err := st.ListEvents(ctx, "grp-page", token, 0, 2)
	if err != nil {
		t.Fatalf("ListEvents(page 1) error = %v", err)
	}
	if len(p1.Events) != 2 || !p1.HasMore || p1.LastSeq != 3 {
		t.Fatalf("page 1 = %+v, want 2 events, HasMore=true, LastSeq=3", p1)
	}
	if p1.Events[0].Seq != 1 || p1.Events[1].Seq != 2 {
		t.Fatalf("page 1 seqs = [%d, %d], want [1, 2]", p1.Events[0].Seq, p1.Events[1].Seq)
	}

	// Second page starting after seq 2.
	p2, err := st.ListEvents(ctx, "grp-page", token, 2, 2)
	if err != nil {
		t.Fatalf("ListEvents(page 2) error = %v", err)
	}
	if len(p2.Events) != 1 || p2.HasMore || p2.LastSeq != 3 || p2.Events[0].Seq != 3 {
		t.Fatalf("page 2 = %+v, want 1 event (seq=3), HasMore=false, LastSeq=3", p2)
	}

	// Empty page after lastSeq returns a non-nil empty slice.
	p3, err := st.ListEvents(ctx, "grp-page", token, 3, 2)
	if err != nil {
		t.Fatalf("ListEvents(page 3) error = %v", err)
	}
	if p3.Events == nil || len(p3.Events) != 0 || p3.HasMore || p3.LastSeq != 3 {
		t.Fatalf("page 3 = %+v, want empty non-nil slice, HasMore=false, LastSeq=3", p3)
	}
}

func TestAppendEventsIdempotencyActivityAndZombieProtection(t *testing.T) {
	ctx := context.Background()
	start := time.Unix(1_700_000_000, 0)
	clk := newFakeClock(start)
	st := openTestSQLite(t, 100*time.Second, clk)

	token := testTokenHash("token")

	// Zombie-group protection: appending to a non-existent group must fail with ErrGroupNotFound.
	_, err := st.AppendEvents(ctx, "ghost", token, []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
	})
	if !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("AppendEvents(missing) err = %v, want ErrGroupNotFound", err)
	}

	if _, err := st.CreateGroup(ctx, "grp-1", token, []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
	}); err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}

	// Read access must NOT bump last_activity_at.
	clk.Advance(50 * time.Second)
	if _, err := st.ListEvents(ctx, "grp-1", token, 0, 10); err != nil {
		t.Fatalf("ListEvents() error = %v", err)
	}
	if got := queryLastActivity(t, st, "grp-1"); got != start.Unix() {
		t.Fatalf("last_activity_at after ListEvents = %d, want %d", got, start.Unix())
	}

	// Pure duplicate retry must NOT bump last_activity_at.
	dupRes, err := st.AppendEvents(ctx, "grp-1", token, []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
	})
	if err != nil {
		t.Fatalf("AppendEvents(duplicate) error = %v", err)
	}
	if dupRes.LastSeq != 1 || len(dupRes.Accepted) != 1 || dupRes.Accepted[0].Seq != 1 {
		t.Fatalf("AppendEvents(duplicate) = %+v, want seq=1", dupRes)
	}
	if got := queryLastActivity(t, st, "grp-1"); got != start.Unix() {
		t.Fatalf("last_activity_at after duplicate AppendEvents = %d, want %d", got, start.Unix())
	}

	// Appending a new event (including an in-batch duplicate) bumps last_activity_at.
	clk.Advance(10 * time.Second)
	wantActivity := clk.Now().Unix()
	appRes, err := st.AppendEvents(ctx, "grp-1", token, []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
		{EventID: "e2", ProtocolVersion: 1, IV: "iv2", Payload: "p2"},
		{EventID: "e2", ProtocolVersion: 1, IV: "iv2", Payload: "p2"},
	})
	if err != nil {
		t.Fatalf("AppendEvents(new) error = %v", err)
	}
	if appRes.LastSeq != 2 || len(appRes.Accepted) != 3 {
		t.Fatalf("AppendEvents(new) = %+v, want LastSeq=2 and 3 accepted items", appRes)
	}
	if appRes.Accepted[0].Seq != 1 || appRes.Accepted[1].Seq != 2 || appRes.Accepted[2].Seq != 2 {
		t.Fatalf("AppendEvents(new) accepted seqs = %+v, want [1, 2, 2]", appRes.Accepted)
	}
	if got := queryLastActivity(t, st, "grp-1"); got != wantActivity {
		t.Fatalf("last_activity_at after new event = %d, want %d", got, wantActivity)
	}
}

func TestTTLExpirationOnAccessAndCascadeCleanup(t *testing.T) {
	ctx := context.Background()
	start := time.Unix(1_700_000_000, 0)
	clk := newFakeClock(start)
	st := openTestSQLite(t, 60*time.Second, clk)

	token := testTokenHash("token")

	if _, err := st.CreateGroup(ctx, "grp-expiring", token, []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
		{EventID: "e2", ProtocolVersion: 1, IV: "iv2", Payload: "p2"},
	}); err != nil {
		t.Fatalf("CreateGroup(expiring) error = %v", err)
	}

	// Advance 30s and create a fresher group.
	clk.Advance(30 * time.Second)
	if _, err := st.CreateGroup(ctx, "grp-fresh", token, []NewEvent{
		{EventID: "f1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
	}); err != nil {
		t.Fatalf("CreateGroup(fresh) error = %v", err)
	}

	// At exactly +60s (now - last_activity == ttl), grp-expiring is still valid (not strictly > ttl).
	clk.Advance(30 * time.Second)
	if _, err := st.ListEvents(ctx, "grp-expiring", token, 0, 10); err != nil {
		t.Fatalf("ListEvents at exact TTL boundary error = %v, want nil", err)
	}
	if deleted, err := st.DeleteExpiredGroups(ctx); err != nil || deleted != 0 {
		t.Fatalf("DeleteExpiredGroups at boundary = (%d, %v), want (0, nil)", deleted, err)
	}

	// At +61s, grp-expiring is expired on access (both read and write) even before cleanup runs.
	clk.Advance(1 * time.Second)
	if _, err := st.ListEvents(ctx, "grp-expiring", token, 0, 10); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("ListEvents(expired) err = %v, want ErrGroupNotFound", err)
	}
	if _, err := st.AppendEvents(ctx, "grp-expiring", token, []NewEvent{
		{EventID: "e3", ProtocolVersion: 1, IV: "iv3", Payload: "p3"},
	}); !errors.Is(err, ErrGroupNotFound) {
		t.Fatalf("AppendEvents(expired) err = %v, want ErrGroupNotFound", err)
	}

	// Cleanup deletes grp-expiring and cascades to its events, leaving grp-fresh intact.
	deleted, err := st.DeleteExpiredGroups(ctx)
	if err != nil {
		t.Fatalf("DeleteExpiredGroups() error = %v", err)
	}
	if deleted != 1 {
		t.Fatalf("DeleteExpiredGroups() = %d, want 1", deleted)
	}

	var orphanedEvents int
	if err := st.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM events WHERE group_id = ?`, "grp-expiring").Scan(&orphanedEvents); err != nil {
		t.Fatalf("count events error = %v", err)
	}
	if orphanedEvents != 0 {
		t.Fatalf("orphaned events after cascade delete = %d, want 0", orphanedEvents)
	}

	fresh, err := st.ListEvents(ctx, "grp-fresh", token, 0, 10)
	if err != nil || len(fresh.Events) != 1 {
		t.Fatalf("ListEvents(grp-fresh) = (%+v, %v), want 1 event", fresh, err)
	}
}

func TestTTLDisabledWhenZero(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, 0, clk)

	token := testTokenHash("token")
	if _, err := st.CreateGroup(ctx, "grp-forever", token, []NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: "iv1", Payload: "p1"},
	}); err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}

	clk.Advance(10 * 365 * 24 * time.Hour)

	deleted, err := st.DeleteExpiredGroups(ctx)
	if err != nil || deleted != 0 {
		t.Fatalf("DeleteExpiredGroups(ttl=0) = (%d, %v), want (0, nil)", deleted, err)
	}
	res, err := st.ListEvents(ctx, "grp-forever", token, 0, 10)
	if err != nil || len(res.Events) != 1 {
		t.Fatalf("ListEvents(ttl=0) = (%+v, %v), want 1 event", res, err)
	}
}

func TestSQLiteConcurrentReadsAndWrites(t *testing.T) {
	ctx := context.Background()
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	st := openTestSQLite(t, time.Hour, clk)

	token := testTokenHash("token")
	if _, err := st.CreateGroup(ctx, "grp-concurrent", token, []NewEvent{
		{EventID: "init", ProtocolVersion: 1, IV: "iv0", Payload: "p0"},
	}); err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}

	const writers = 8
	const eventsPerWriter = 5

	var wg sync.WaitGroup
	errCh := make(chan error, writers*2)

	for w := range writers {
		wg.Add(2)

		go func(writerID int) {
			defer wg.Done()
			for i := range eventsPerWriter {
				_, err := st.AppendEvents(ctx, "grp-concurrent", token, []NewEvent{
					{
						EventID:         fmt.Sprintf("w%d-e%d", writerID, i),
						ProtocolVersion: 1,
						IV:              "iv",
						Payload:         "payload",
					},
				})
				if err != nil {
					errCh <- fmt.Errorf("writer %d iter %d: %w", writerID, i, err)
					return
				}
			}
		}(w)

		go func(readerID int) {
			defer wg.Done()
			for range eventsPerWriter {
				if _, err := st.ListEvents(ctx, "grp-concurrent", token, 0, 50); err != nil {
					errCh <- fmt.Errorf("reader %d: %w", readerID, err)
					return
				}
			}
		}(w)
	}

	wg.Wait()
	close(errCh)

	for err := range errCh {
		t.Fatalf("concurrent access failed: %v", err)
	}

	res, err := st.ListEvents(ctx, "grp-concurrent", token, 0, 100)
	if err != nil {
		t.Fatalf("final ListEvents() error = %v", err)
	}
	wantTotal := 1 + writers*eventsPerWriter
	if len(res.Events) != wantTotal || res.LastSeq != int64(wantTotal) {
		t.Fatalf("got %d events (LastSeq=%d), want %d", len(res.Events), res.LastSeq, wantTotal)
	}
}

func queryLastActivity(t *testing.T, st *SQLiteStore, groupID string) int64 {
	t.Helper()
	var ts int64
	if err := st.db.QueryRowContext(context.Background(), `SELECT last_activity_at FROM groups WHERE group_id = ?`, groupID).Scan(&ts); err != nil {
		t.Fatalf("query last_activity_at error = %v", err)
	}
	return ts
}
