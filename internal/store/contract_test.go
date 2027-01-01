package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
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

func eventEqual(a, b Event) bool {
	return a.Seq == b.Seq &&
		a.EventID == b.EventID &&
		a.ProtocolVersion == b.ProtocolVersion &&
		bytes.Equal(a.IV, b.IV) &&
		bytes.Equal(a.Payload, b.Payload)
}

type storeTestEnv struct {
	store             Store
	queryLastActivity func(t *testing.T, groupID string) int64
	countEvents       func(t *testing.T, groupID string) int
	resetGroup        func(t *testing.T, groupID string)
}

type storeFactoryOptions struct {
	TTL       time.Duration
	MaxEvents int
	Clock     *fakeClock
}

type storeFactory func(t *testing.T, opts storeFactoryOptions) storeTestEnv

func runStoreContractTests(t *testing.T, open storeFactory) {
	t.Run("Ping", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{TTL: time.Hour, Clock: clk})

		if err := env.store.Ping(ctx); err != nil {
			t.Fatalf("Ping() error = %v", err)
		}
	})

	t.Run("CreateGroupIdempotencyConflictAndExpiredRecreate", func(t *testing.T) {
		ctx := context.Background()
		start := time.Unix(1_700_000_000, 0)
		clk := newFakeClock(start)
		env := open(t, storeFactoryOptions{TTL: 60 * time.Second, Clock: clk})
		st := env.store

		tokenA := testTokenHash("token-a")
		tokenB := testTokenHash("token-b")

		ev1 := NewEvent{EventID: "ev-1", ProtocolVersion: 1, IV: []byte("iv-1"), Payload: []byte("payload-1")}
		ev2 := NewEvent{EventID: "ev-2", ProtocolVersion: 1, IV: []byte("iv-2"), Payload: []byte("payload-2")}
		ev3 := NewEvent{EventID: "ev-3", ProtocolVersion: 1, IV: []byte("iv-3"), Payload: []byte("payload-3")}

		res, err := st.CreateGroup(ctx, "grp-1", tokenA, []NewEvent{ev1})
		if err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}
		if !res.Created || res.LastSeq != 1 || len(res.Accepted) != 1 || res.Accepted[0].Seq != 1 {
			t.Fatalf("CreateGroup() = %+v, want Created=true LastSeq=1", res)
		}
		if len(res.Accepted[0].SeqMark) != SeqMarkBytes {
			t.Fatalf("CreateGroup() mark length = %d, want %d", len(res.Accepted[0].SeqMark), SeqMarkBytes)
		}
		if res.LastActivityAt != start.Unix() {
			t.Fatalf("CreateGroup() LastActivityAt = %d, want %d", res.LastActivityAt, start.Unix())
		}

		// Pure duplicate idempotent retry must not bump last_activity_at.
		clk.Advance(10 * time.Second)
		dupRetry, err := st.CreateGroup(ctx, "grp-1", tokenA, []NewEvent{ev1})
		if err != nil {
			t.Fatalf("CreateGroup(dup retry) error = %v", err)
		}
		if dupRetry.Created || dupRetry.LastSeq != 1 || len(dupRetry.Accepted) != 1 || dupRetry.Accepted[0].Seq != 1 {
			t.Fatalf("CreateGroup(dup retry) = %+v, want Created=false LastSeq=1", dupRetry)
		}
		if !bytes.Equal(dupRetry.Accepted[0].SeqMark, res.Accepted[0].SeqMark) {
			t.Fatalf("CreateGroup(dup retry) mark = %x, want original %x", dupRetry.Accepted[0].SeqMark, res.Accepted[0].SeqMark)
		}
		if got := env.queryLastActivity(t, "grp-1"); got != start.Unix() {
			t.Fatalf("last_activity_at after pure duplicate CreateGroup = %d, want %d", got, start.Unix())
		}
		if dupRetry.LastActivityAt != start.Unix() {
			t.Fatalf("CreateGroup(dup retry) LastActivityAt = %d, want %d", dupRetry.LastActivityAt, start.Unix())
		}

		// Idempotent retry with the same token and initial event plus a second event.
		clk.Advance(5 * time.Second)
		wantRetryActivity := clk.Now().Unix()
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
		if !bytes.Equal(retryRes.Accepted[0].SeqMark, res.Accepted[0].SeqMark) {
			t.Fatalf("CreateGroup(retry) initial mark = %x, want original %x", retryRes.Accepted[0].SeqMark, res.Accepted[0].SeqMark)
		}
		if len(retryRes.Accepted[1].SeqMark) != SeqMarkBytes {
			t.Fatalf("CreateGroup(retry) added mark length = %d, want %d", len(retryRes.Accepted[1].SeqMark), SeqMarkBytes)
		}
		if got := env.queryLastActivity(t, "grp-1"); got != wantRetryActivity {
			t.Fatalf("last_activity_at after retry with new event = %d, want %d", got, wantRetryActivity)
		}
		if retryRes.LastActivityAt != wantRetryActivity {
			t.Fatalf("retry LastActivityAt = %d, want %d", retryRes.LastActivityAt, wantRetryActivity)
		}

		// Conflict with wrong token.
		if _, err := st.CreateGroup(ctx, "grp-1", tokenB, []NewEvent{ev1}); !errors.Is(err, ErrGroupConflict) {
			t.Fatalf("CreateGroup(wrong token) err = %v, want ErrGroupConflict", err)
		}

		// Conflict with wrong initial event ID.
		if _, err := st.CreateGroup(ctx, "grp-1", tokenA, []NewEvent{ev2}); !errors.Is(err, ErrGroupConflict) {
			t.Fatalf("CreateGroup(wrong initial event) err = %v, want ErrGroupConflict", err)
		}

		// Once expired, creating the same group ID again purges the stale group and succeeds cleanly.
		clk.Advance(61 * time.Second)
		recreated, err := st.CreateGroup(ctx, "grp-1", tokenB, []NewEvent{ev3})
		if err != nil {
			t.Fatalf("CreateGroup(recreate expired) error = %v", err)
		}
		if !recreated.Created || recreated.LastSeq != 1 || len(recreated.Accepted) != 1 || recreated.Accepted[0].EventID != ev3.EventID {
			t.Fatalf("CreateGroup(recreate expired) = %+v, want Created=true LastSeq=1 with ev3", recreated)
		}
		if got := env.countEvents(t, "grp-1"); got != 1 {
			t.Fatalf("event count after recreating expired group = %d, want 1", got)
		}
	})

	t.Run("ListEventsPaginationAndAuth", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{TTL: 24 * time.Hour, Clock: clk})
		st := env.store

		token := testTokenHash("secret-token")
		wrongToken := testTokenHash("wrong-token")

		iv1 := []byte{0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0xfc, 0xfd, 0xfe, 0xff}
		iv2 := []byte{0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b}
		iv3 := []byte{0xff, 0xfe, 0xfd, 0xfc, 0x00, 0x00, 0x80, 0x7f, 0x20, 0x21, 0x22, 0x23}

		payload1 := []byte{0x00, 0x01, 0x02, 0x7f, 0x80, 0xfb, 0xfc, 0xfd, 0xfe, 0xff, 0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x11}
		payload2 := []byte("binary-payload-2-\x00\xff")
		payload3 := []byte{0xff, 0x00, 0xbe, 0xef, 0xde, 0xad, 0xca, 0xfe, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09}

		initial := []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: iv1, Payload: payload1},
			{EventID: "e2", ProtocolVersion: 1, IV: iv2, Payload: payload2},
			{EventID: "e3", ProtocolVersion: 1, IV: iv3, Payload: payload3},
		}
		if _, err := st.CreateGroup(ctx, "grp-page", token, initial); err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}

		// Anti-enumeration: unknown group and wrong token both return ErrGroupNotFound.
		if _, err := st.ListEvents(ctx, "missing", token, 0, 10, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("ListEvents(missing) err = %v, want ErrGroupNotFound", err)
		}
		if _, err := st.ListEvents(ctx, "grp-page", wrongToken, 0, 10, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("ListEvents(wrong token) err = %v, want ErrGroupNotFound", err)
		}

		// First page of size 2.
		p1, err := st.ListEvents(ctx, "grp-page", token, 0, 2, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(page 1) error = %v", err)
		}
		if len(p1.Events) != 2 || !p1.HasMore || p1.LastSeq != 3 {
			t.Fatalf("page 1 = %+v, want 2 events, HasMore=true, LastSeq=3", p1)
		}
		if len(p1.Events[0].SeqMark) != SeqMarkBytes || len(p1.Events[1].SeqMark) != SeqMarkBytes {
			t.Fatalf("page 1 marks have invalid lengths: [%d %d]", len(p1.Events[0].SeqMark), len(p1.Events[1].SeqMark))
		}
		wantE1 := Event{Seq: 1, EventID: "e1", ProtocolVersion: 1, IV: iv1, Payload: payload1}
		wantE2 := Event{Seq: 2, EventID: "e2", ProtocolVersion: 1, IV: iv2, Payload: payload2}
		if !eventEqual(p1.Events[0], wantE1) || !eventEqual(p1.Events[1], wantE2) {
			t.Fatalf("page 1 events = %+v, want e1 and e2 with exact binary fields", p1.Events)
		}

		// Second page starting after seq 2.
		p2, err := st.ListEvents(ctx, "grp-page", token, 2, 2, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(page 2) error = %v", err)
		}
		wantE3 := Event{Seq: 3, EventID: "e3", ProtocolVersion: 1, IV: iv3, Payload: payload3}
		if len(p2.Events) != 1 || p2.HasMore || p2.LastSeq != 3 || !eventEqual(p2.Events[0], wantE3) {
			t.Fatalf("page 2 = %+v, want 1 event (e3, seq=3), HasMore=false, LastSeq=3", p2)
		}
		if len(p2.Events[0].SeqMark) != SeqMarkBytes {
			t.Fatalf("page 2 mark length = %d, want %d", len(p2.Events[0].SeqMark), SeqMarkBytes)
		}

		// Empty page after lastSeq returns a non-nil empty slice.
		p3, err := st.ListEvents(ctx, "grp-page", token, 3, 2, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(page 3) error = %v", err)
		}
		if p3.Events == nil || len(p3.Events) != 0 || p3.HasMore || p3.LastSeq != 3 {
			t.Fatalf("page 3 = %+v, want empty non-nil slice, HasMore=false, LastSeq=3", p3)
		}
	})

	t.Run("KnownPositionConflictAndReissuedSequence", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{Clock: clk})
		st := env.store
		token := testTokenHash("position-token")
		original := NewEvent{EventID: "position-event", ProtocolVersion: 1, IV: []byte("iv"), Payload: []byte("payload")}

		created, err := st.CreateGroup(ctx, "grp-position", token, []NewEvent{original})
		if err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}
		for _, invalid := range []KnownPosition{
			{Seq: -1},
			{Seq: 0, SeqMark: []byte{1}},
			{Seq: 1},
			{Seq: 1, SeqMark: []byte{1}},
		} {
			if _, err := st.ListEvents(ctx, "grp-position", token, 0, 10, invalid); err == nil {
				t.Fatalf("ListEvents(%+v) succeeded with an invalid position", invalid)
			}
			if _, err := st.AppendEvents(ctx, "grp-position", token, []NewEvent{original}, invalid); err == nil {
				t.Fatalf("AppendEvents(%+v) succeeded with an invalid position", invalid)
			}
		}
		known := KnownPosition{Seq: 1, SeqMark: created.Accepted[0].SeqMark}
		if _, err := st.ListEvents(ctx, "grp-position", token, 0, 10, known); err != nil {
			t.Fatalf("ListEvents(valid position) error = %v", err)
		}

		wrongSeqMark := append([]byte(nil), known.SeqMark...)
		wrongSeqMark[0] ^= 0xff
		wrong := KnownPosition{Seq: known.Seq, SeqMark: wrongSeqMark}
		if _, err := st.ListEvents(ctx, "grp-position", token, 0, 10, wrong); !errors.Is(err, ErrHistoryConflict) {
			t.Fatalf("ListEvents(wrong mark) err = %v, want ErrHistoryConflict", err)
		}
		if _, err := st.ListEvents(ctx, "grp-position", token, 0, 10, KnownPosition{Seq: 2, SeqMark: known.SeqMark}); !errors.Is(err, ErrHistoryConflict) {
			t.Fatalf("ListEvents(missing position) err = %v, want ErrHistoryConflict", err)
		}

		next := NewEvent{EventID: "position-event-2", ProtocolVersion: 1, IV: []byte("iv2"), Payload: []byte("payload2")}
		appended, err := st.AppendEvents(ctx, "grp-position", token, []NewEvent{next}, known)
		if err != nil {
			t.Fatalf("AppendEvents(valid position) error = %v", err)
		}
		if len(appended.Accepted) != 1 || len(appended.Accepted[0].SeqMark) != SeqMarkBytes {
			t.Fatalf("AppendEvents(valid position) accepted = %+v, want a 16-byte mark", appended.Accepted)
		}

		staleHigher := KnownPosition{Seq: appended.Accepted[0].Seq, SeqMark: append([]byte(nil), appended.Accepted[0].SeqMark...)}
		staleHigher.SeqMark[SeqMarkBytes-1] ^= 0xff
		rejected := NewEvent{EventID: "must-not-append", ProtocolVersion: 1, IV: []byte("iv3"), Payload: []byte("payload3")}
		if _, err := st.AppendEvents(ctx, "grp-position", token, []NewEvent{rejected}, staleHigher); !errors.Is(err, ErrHistoryConflict) {
			t.Fatalf("AppendEvents(wrong higher mark) err = %v, want ErrHistoryConflict", err)
		}
		if got := env.countEvents(t, "grp-position"); got != 2 {
			t.Fatalf("event count after rejected append = %d, want 2", got)
		}

		if env.resetGroup == nil {
			t.Fatal("store test environment does not provide resetGroup")
		}
		env.resetGroup(t, "grp-position")
		reissued, err := st.AppendEvents(ctx, "grp-position", token, []NewEvent{original}, KnownPosition{})
		if err != nil {
			t.Fatalf("AppendEvents(reissued event) error = %v", err)
		}
		if len(reissued.Accepted) != 1 || reissued.Accepted[0].Seq != 1 {
			t.Fatalf("AppendEvents(reissued event) = %+v, want seq 1", reissued.Accepted)
		}
		if bytes.Equal(reissued.Accepted[0].SeqMark, known.SeqMark) {
			t.Fatalf("reissued sequence reused old seqMark %x", known.SeqMark)
		}
		retried, err := st.AppendEvents(ctx, "grp-position", token, []NewEvent{original}, KnownPosition{})
		if err != nil {
			t.Fatalf("AppendEvents(idempotent reissue retry) error = %v", err)
		}
		if !bytes.Equal(retried.Accepted[0].SeqMark, reissued.Accepted[0].SeqMark) {
			t.Fatalf("idempotent retry mark = %x, want %x", retried.Accepted[0].SeqMark, reissued.Accepted[0].SeqMark)
		}
	})

	t.Run("AppendEventsIdempotencyActivityAndZombieProtection", func(t *testing.T) {
		ctx := context.Background()
		start := time.Unix(1_700_000_000, 0)
		clk := newFakeClock(start)
		env := open(t, storeFactoryOptions{TTL: 100 * time.Second, Clock: clk})
		st := env.store

		token := testTokenHash("token")
		wrongToken := testTokenHash("wrong-token")

		// Zombie-group protection: appending to a non-existent group must fail with ErrGroupNotFound.
		_, err := st.AppendEvents(ctx, "ghost", token, []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
		}, KnownPosition{})
		if !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("AppendEvents(missing) err = %v, want ErrGroupNotFound", err)
		}

		if _, err := st.CreateGroup(ctx, "grp-1", token, []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
		}); err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}

		// Anti-enumeration: wrong token on AppendEvents must fail with ErrGroupNotFound.
		if _, err := st.AppendEvents(ctx, "grp-1", wrongToken, []NewEvent{
			{EventID: "e2", ProtocolVersion: 1, IV: []byte("iv2"), Payload: []byte("p2")},
		}, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("AppendEvents(wrong token) err = %v, want ErrGroupNotFound", err)
		}

		// Read access must NOT bump last_activity_at.
		clk.Advance(50 * time.Second)
		listed, err := st.ListEvents(ctx, "grp-1", token, 0, 10, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents() error = %v", err)
		}
		if listed.LastActivityAt != start.Unix() {
			t.Fatalf("ListEvents() LastActivityAt = %d, want %d", listed.LastActivityAt, start.Unix())
		}
		if got := env.queryLastActivity(t, "grp-1"); got != start.Unix() {
			t.Fatalf("last_activity_at after ListEvents = %d, want %d", got, start.Unix())
		}

		// Pure duplicate retry must NOT bump last_activity_at.
		dupRes, err := st.AppendEvents(ctx, "grp-1", token, []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
		}, KnownPosition{})
		if err != nil {
			t.Fatalf("AppendEvents(duplicate) error = %v", err)
		}
		if dupRes.LastSeq != 1 || len(dupRes.Accepted) != 1 || dupRes.Accepted[0].Seq != 1 {
			t.Fatalf("AppendEvents(duplicate) = %+v, want seq=1", dupRes)
		}
		if dupRes.LastActivityAt != start.Unix() {
			t.Fatalf("AppendEvents(duplicate) LastActivityAt = %d, want %d", dupRes.LastActivityAt, start.Unix())
		}
		if got := env.queryLastActivity(t, "grp-1"); got != start.Unix() {
			t.Fatalf("last_activity_at after duplicate AppendEvents = %d, want %d", got, start.Unix())
		}

		// Appending a new event (including an in-batch duplicate) bumps last_activity_at.
		clk.Advance(10 * time.Second)
		wantActivity := clk.Now().Unix()
		appRes, err := st.AppendEvents(ctx, "grp-1", token, []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
			{EventID: "e2", ProtocolVersion: 1, IV: []byte("iv2"), Payload: []byte("p2")},
			{EventID: "e2", ProtocolVersion: 1, IV: []byte("iv2"), Payload: []byte("p2")},
		}, KnownPosition{})
		if err != nil {
			t.Fatalf("AppendEvents(new) error = %v", err)
		}
		if appRes.LastSeq != 2 || len(appRes.Accepted) != 3 {
			t.Fatalf("AppendEvents(new) = %+v, want LastSeq=2 and 3 accepted items", appRes)
		}
		if appRes.Accepted[0].Seq != 1 || appRes.Accepted[1].Seq != 2 || appRes.Accepted[2].Seq != 2 {
			t.Fatalf("AppendEvents(new) accepted seqs = %+v, want [1, 2, 2]", appRes.Accepted)
		}
		if appRes.LastActivityAt != wantActivity {
			t.Fatalf("AppendEvents(new) LastActivityAt = %d, want %d", appRes.LastActivityAt, wantActivity)
		}
		if got := env.queryLastActivity(t, "grp-1"); got != wantActivity {
			t.Fatalf("last_activity_at after new event = %d, want %d", got, wantActivity)
		}
		if got := env.countEvents(t, "grp-1"); got != 2 {
			t.Fatalf("persisted event count = %d, want 2", got)
		}
	})

	t.Run("TTLExpirationOnAccessAndCascadeCleanup", func(t *testing.T) {
		ctx := context.Background()
		start := time.Unix(1_700_000_000, 0)
		clk := newFakeClock(start)
		env := open(t, storeFactoryOptions{TTL: 60 * time.Second, Clock: clk})
		st := env.store

		token := testTokenHash("token")

		if _, err := st.CreateGroup(ctx, "grp-expiring", token, []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
			{EventID: "e2", ProtocolVersion: 1, IV: []byte("iv2"), Payload: []byte("p2")},
		}); err != nil {
			t.Fatalf("CreateGroup(expiring) error = %v", err)
		}

		// Advance 30s and create a fresher group.
		clk.Advance(30 * time.Second)
		if _, err := st.CreateGroup(ctx, "grp-fresh", token, []NewEvent{
			{EventID: "f1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
		}); err != nil {
			t.Fatalf("CreateGroup(fresh) error = %v", err)
		}

		// At exactly +60s (now - last_activity == ttl), grp-expiring is still valid (not strictly > ttl).
		clk.Advance(30 * time.Second)
		if _, err := st.ListEvents(ctx, "grp-expiring", token, 0, 10, KnownPosition{}); err != nil {
			t.Fatalf("ListEvents at exact TTL boundary error = %v, want nil", err)
		}
		if deleted, err := st.DeleteExpiredGroups(ctx); err != nil || deleted != 0 {
			t.Fatalf("DeleteExpiredGroups at boundary = (%d, %v), want (0, nil)", deleted, err)
		}

		// At +61s, grp-expiring is expired on access (both read and write) even before cleanup runs.
		clk.Advance(1 * time.Second)
		if _, err := st.ListEvents(ctx, "grp-expiring", token, 0, 10, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("ListEvents(expired) err = %v, want ErrGroupNotFound", err)
		}
		if _, err := st.AppendEvents(ctx, "grp-expiring", token, []NewEvent{
			{EventID: "e3", ProtocolVersion: 1, IV: []byte("iv3"), Payload: []byte("p3")},
		}, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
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

		if orphanedEvents := env.countEvents(t, "grp-expiring"); orphanedEvents != 0 {
			t.Fatalf("orphaned events after cascade delete = %d, want 0", orphanedEvents)
		}

		fresh, err := st.ListEvents(ctx, "grp-fresh", token, 0, 10, KnownPosition{})
		if err != nil || len(fresh.Events) != 1 {
			t.Fatalf("ListEvents(grp-fresh) = (%+v, %v), want 1 event", fresh, err)
		}
	})

	t.Run("TTLDisabledWhenZero", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{TTL: 0, Clock: clk})
		st := env.store

		token := testTokenHash("token")
		if _, err := st.CreateGroup(ctx, "grp-forever", token, []NewEvent{
			{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
		}); err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}

		clk.Advance(10 * 365 * 24 * time.Hour)

		deleted, err := st.DeleteExpiredGroups(ctx)
		if err != nil || deleted != 0 {
			t.Fatalf("DeleteExpiredGroups(ttl=0) = (%d, %v), want (0, nil)", deleted, err)
		}
		res, err := st.ListEvents(ctx, "grp-forever", token, 0, 10, KnownPosition{})
		if err != nil || len(res.Events) != 1 {
			t.Fatalf("ListEvents(ttl=0) = (%+v, %v), want 1 event", res, err)
		}
	})

	t.Run("ConcurrentReadsAndWrites", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{TTL: time.Hour, Clock: clk})
		st := env.store

		token := testTokenHash("token")
		if _, err := st.CreateGroup(ctx, "grp-concurrent", token, []NewEvent{
			{EventID: "init", ProtocolVersion: 1, IV: []byte("iv0"), Payload: []byte("p0")},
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
							IV:              []byte("iv"),
							Payload:         []byte("payload"),
						},
					}, KnownPosition{})
					if err != nil {
						errCh <- fmt.Errorf("writer %d iter %d: %w", writerID, i, err)
						return
					}
				}
			}(w)

			go func(readerID int) {
				defer wg.Done()
				for range eventsPerWriter {
					if _, err := st.ListEvents(ctx, "grp-concurrent", token, 0, 50, KnownPosition{}); err != nil {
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

		res, err := st.ListEvents(ctx, "grp-concurrent", token, 0, 100, KnownPosition{})
		if err != nil {
			t.Fatalf("final ListEvents() error = %v", err)
		}
		wantTotal := 1 + writers*eventsPerWriter
		if len(res.Events) != wantTotal || res.LastSeq != int64(wantTotal) {
			t.Fatalf("got %d events (LastSeq=%d), want %d", len(res.Events), res.LastSeq, wantTotal)
		}
		for i, ev := range res.Events {
			if ev.Seq != int64(i+1) {
				t.Fatalf("event[%d].Seq = %d, want %d", i, ev.Seq, i+1)
			}
		}
	})

	t.Run("ConcurrentCreateGroupRace", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{TTL: time.Hour, Clock: clk})
		st := env.store

		const workers = 8

		// Case 1: identical retries race -> exactly 1 Created=true, workers-1 Created=false.
		token := testTokenHash("race-token")
		initEvent := NewEvent{EventID: "race-init", ProtocolVersion: 1, IV: []byte("iv-race"), Payload: []byte("p-race")}

		startCh := make(chan struct{})
		var (
			wg           sync.WaitGroup
			createdCount atomic.Int32
			retryCount   atomic.Int32
		)
		errCh := make(chan error, workers)

		for range workers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-startCh
				res, err := st.CreateGroup(ctx, "grp-race-idempotent", token, []NewEvent{initEvent})
				if err != nil {
					errCh <- err
					return
				}
				if res.LastSeq != 1 || len(res.Accepted) != 1 || res.Accepted[0].Seq != 1 {
					errCh <- fmt.Errorf("unexpected create result: %+v", res)
					return
				}
				if res.Created {
					createdCount.Add(1)
				} else {
					retryCount.Add(1)
				}
			}()
		}

		close(startCh)
		wg.Wait()
		close(errCh)

		for err := range errCh {
			t.Fatalf("concurrent idempotent CreateGroup failed: %v", err)
		}
		if createdCount.Load() != 1 || retryCount.Load() != workers-1 {
			t.Fatalf("created=%d retry=%d, want created=1 retry=%d", createdCount.Load(), retryCount.Load(), workers-1)
		}

		// Case 2: conflicting tokens race -> exactly 1 Created=true, workers-1 ErrGroupConflict.
		startConflictCh := make(chan struct{})
		var (
			conflictCreated atomic.Int32
			conflictErrs    atomic.Int32
		)
		conflictErrCh := make(chan error, workers)

		for i := range workers {
			wg.Add(1)
			go func(workerID int) {
				defer wg.Done()
				<-startConflictCh
				workerToken := testTokenHash(fmt.Sprintf("conflict-token-%d", workerID))
				res, err := st.CreateGroup(ctx, "grp-race-conflict", workerToken, []NewEvent{
					{EventID: fmt.Sprintf("init-%d", workerID), ProtocolVersion: 1, IV: []byte("iv"), Payload: []byte("p")},
				})
				if errors.Is(err, ErrGroupConflict) {
					conflictErrs.Add(1)
					return
				}
				if err != nil {
					conflictErrCh <- err
					return
				}
				if !res.Created {
					conflictErrCh <- fmt.Errorf("expected Created=true for winning worker, got %+v", res)
					return
				}
				conflictCreated.Add(1)
			}(i)
		}

		close(startConflictCh)
		wg.Wait()
		close(conflictErrCh)

		for err := range conflictErrCh {
			t.Fatalf("concurrent conflicting CreateGroup failed: %v", err)
		}
		if conflictCreated.Load() != 1 || conflictErrs.Load() != workers-1 {
			t.Fatalf("created=%d conflicts=%d, want created=1 conflicts=%d", conflictCreated.Load(), conflictErrs.Load(), workers-1)
		}
	})

	t.Run("MaxEventsEnforcement", func(t *testing.T) {
		ctx := context.Background()
		start := time.Unix(1_700_000_000, 0)
		clk := newFakeClock(start)
		env := open(t, storeFactoryOptions{
			TTL:       60 * time.Second,
			MaxEvents: 3,
			Clock:     clk,
		})
		st := env.store

		token := testTokenHash("limit-token")
		wrongToken := testTokenHash("wrong-limit-token")

		mkEv := func(id string) NewEvent {
			return NewEvent{
				EventID:         id,
				ProtocolVersion: 1,
				IV:              []byte("iv-" + id),
				Payload:         []byte("payload-" + id),
			}
		}

		// CreateGroup exceeding limit rolls back atomically (no partially created group).
		if _, err := st.CreateGroup(ctx, "grp-too-big", token, []NewEvent{
			mkEv("b1"), mkEv("b2"), mkEv("b3"), mkEv("b4"),
		}); !errors.Is(err, ErrGroupEventLimitReached) {
			t.Fatalf("CreateGroup(over limit) err = %v, want ErrGroupEventLimitReached", err)
		}
		if _, err := st.ListEvents(ctx, "grp-too-big", token, 0, 10, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("ListEvents(rolled-back group) err = %v, want ErrGroupNotFound", err)
		}
		if got := env.countEvents(t, "grp-too-big"); got != 0 {
			t.Fatalf("event count for rolled-back group = %d, want 0", got)
		}

		// CreateGroup with duplicate inside initial batch counts only unique events (3 unique <= limit 3).
		dupCreateRes, err := st.CreateGroup(ctx, "grp-exact-init", token, []NewEvent{
			mkEv("i1"), mkEv("i2"), mkEv("i2"), mkEv("i3"),
		})
		if err != nil {
			t.Fatalf("CreateGroup(exact limit with in-batch dup) error = %v", err)
		}
		if !dupCreateRes.Created || dupCreateRes.LastSeq != 3 {
			t.Fatalf("CreateGroup(exact limit) = %+v, want Created=true LastSeq=3", dupCreateRes)
		}

		// Create normal group with 1 event (below limit).
		if _, err := st.CreateGroup(ctx, "grp-limit", token, []NewEvent{mkEv("e1")}); err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}

		listBefore, err := st.ListEvents(ctx, "grp-limit", token, 0, 10, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(below limit) error = %v", err)
		}
		if listBefore.LimitReached || listBefore.LastSeq != 1 {
			t.Fatalf("ListEvents(below limit) = %+v, want LimitReached=false LastSeq=1", listBefore)
		}

		// Batch that would cross the limit (1 + 3 = 4 > 3) must fail atomically without partial writes or activity bump.
		clk.Advance(10 * time.Second)
		if _, err := st.AppendEvents(ctx, "grp-limit", token, []NewEvent{
			mkEv("e2"), mkEv("e3"), mkEv("e4"),
		}, KnownPosition{}); !errors.Is(err, ErrGroupEventLimitReached) {
			t.Fatalf("AppendEvents(crossing limit) err = %v, want ErrGroupEventLimitReached", err)
		}
		if got := env.countEvents(t, "grp-limit"); got != 1 {
			t.Fatalf("event count after rejected batch = %d, want 1", got)
		}
		if got := env.queryLastActivity(t, "grp-limit"); got != start.Unix() {
			t.Fatalf("last_activity_at after rejected batch = %d, want %d", got, start.Unix())
		}

		// Append up to exact limit (1 + 2 unique = 3), including an in-batch duplicate and an already stored event.
		clk.Advance(5 * time.Second)
		fullActivity := clk.Now().Unix()
		appRes, err := st.AppendEvents(ctx, "grp-limit", token, []NewEvent{
			mkEv("e1"), mkEv("e2"), mkEv("e3"), mkEv("e3"),
		}, KnownPosition{})
		if err != nil {
			t.Fatalf("AppendEvents(up to exact limit) error = %v", err)
		}
		if appRes.LastSeq != 3 {
			t.Fatalf("AppendEvents(exact limit) LastSeq = %d, want 3", appRes.LastSeq)
		}

		// Group is now full: ListEvents remains readable (including pagination) with LimitReached == true.
		clk.Advance(5 * time.Second)
		page1, err := st.ListEvents(ctx, "grp-limit", token, 0, 2, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(full page 1) error = %v", err)
		}
		if !page1.LimitReached || !page1.HasMore || page1.LastSeq != 3 || len(page1.Events) != 2 {
			t.Fatalf("ListEvents(full page 1) = %+v, want LimitReached=true HasMore=true LastSeq=3 len=2", page1)
		}
		page2, err := st.ListEvents(ctx, "grp-limit", token, 2, 2, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(full page 2) error = %v", err)
		}
		if !page2.LimitReached || page2.HasMore || page2.LastSeq != 3 || len(page2.Events) != 1 {
			t.Fatalf("ListEvents(full page 2) = %+v, want LimitReached=true HasMore=false LastSeq=3 len=1", page2)
		}
		if got := env.queryLastActivity(t, "grp-limit"); got != fullActivity {
			t.Fatalf("last_activity_at after reads on full group = %d, want %d", got, fullActivity)
		}

		// Single new event on full group is rejected without bumping last_activity_at.
		clk.Advance(5 * time.Second)
		if _, err := st.AppendEvents(ctx, "grp-limit", token, []NewEvent{mkEv("e4")}, KnownPosition{}); !errors.Is(err, ErrGroupEventLimitReached) {
			t.Fatalf("AppendEvents(single over limit) err = %v, want ErrGroupEventLimitReached", err)
		}
		// Mixed batch (existing + new) on full group is also rejected atomically.
		if _, err := st.AppendEvents(ctx, "grp-limit", token, []NewEvent{mkEv("e1"), mkEv("e4")}, KnownPosition{}); !errors.Is(err, ErrGroupEventLimitReached) {
			t.Fatalf("AppendEvents(mixed over limit) err = %v, want ErrGroupEventLimitReached", err)
		}
		if got := env.countEvents(t, "grp-limit"); got != 3 {
			t.Fatalf("event count on full group = %d, want 3", got)
		}
		if got := env.queryLastActivity(t, "grp-limit"); got != fullActivity {
			t.Fatalf("last_activity_at after rejected writes = %d, want %d", got, fullActivity)
		}

		// Pure idempotent AppendEvents retry on full group succeeds without bumping last_activity_at.
		dupAppend, err := st.AppendEvents(ctx, "grp-limit", token, []NewEvent{mkEv("e1"), mkEv("e2"), mkEv("e3")}, KnownPosition{})
		if err != nil {
			t.Fatalf("AppendEvents(idempotent retry on full group) error = %v", err)
		}
		if dupAppend.LastSeq != 3 || len(dupAppend.Accepted) != 3 {
			t.Fatalf("AppendEvents(idempotent retry) = %+v, want LastSeq=3 len=3", dupAppend)
		}
		if got := env.queryLastActivity(t, "grp-limit"); got != fullActivity {
			t.Fatalf("last_activity_at after duplicate retry on full group = %d, want %d", got, fullActivity)
		}

		// Pure idempotent CreateGroup retry on full group succeeds; adding a new event fails with limit error;
		// wrong token still returns ErrGroupConflict.
		dupCreateRetry, err := st.CreateGroup(ctx, "grp-limit", token, []NewEvent{mkEv("e1"), mkEv("e2")})
		if err != nil {
			t.Fatalf("CreateGroup(idempotent retry on full group) error = %v", err)
		}
		if dupCreateRetry.Created || dupCreateRetry.LastSeq != 3 {
			t.Fatalf("CreateGroup(idempotent retry) = %+v, want Created=false LastSeq=3", dupCreateRetry)
		}
		if _, err := st.CreateGroup(ctx, "grp-limit", token, []NewEvent{mkEv("e1"), mkEv("e4")}); !errors.Is(err, ErrGroupEventLimitReached) {
			t.Fatalf("CreateGroup(retry adding over limit) err = %v, want ErrGroupEventLimitReached", err)
		}
		if _, err := st.CreateGroup(ctx, "grp-limit", wrongToken, []NewEvent{mkEv("e1")}); !errors.Is(err, ErrGroupConflict) {
			t.Fatalf("CreateGroup(wrong token on full group) err = %v, want ErrGroupConflict", err)
		}

		// Anti-enumeration: wrong token on full group still returns ErrGroupNotFound.
		if _, err := st.AppendEvents(ctx, "grp-limit", wrongToken, []NewEvent{mkEv("e4")}, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("AppendEvents(wrong token on full group) err = %v, want ErrGroupNotFound", err)
		}

		// TTL expiration still takes precedence and cleans up full groups normally.
		clk.Advance(56 * time.Second) // > 60s since fullActivity
		if _, err := st.ListEvents(ctx, "grp-limit", token, 0, 10, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("ListEvents(expired full group) err = %v, want ErrGroupNotFound", err)
		}
		if _, err := st.AppendEvents(ctx, "grp-limit", token, []NewEvent{mkEv("e4")}, KnownPosition{}); !errors.Is(err, ErrGroupNotFound) {
			t.Fatalf("AppendEvents(expired full group) err = %v, want ErrGroupNotFound", err)
		}
		deleted, err := st.DeleteExpiredGroups(ctx)
		if err != nil || deleted < 1 {
			t.Fatalf("DeleteExpiredGroups() = (%d, %v), want >= 1 deleted", deleted, err)
		}
	})

	t.Run("MaxEventsDisabledWhenZero", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{
			TTL:       time.Hour,
			MaxEvents: 0,
			Clock:     clk,
		})
		st := env.store
		token := testTokenHash("unlimited-token")

		if _, err := st.CreateGroup(ctx, "grp-unlimited", token, []NewEvent{
			{EventID: "u0", ProtocolVersion: 1, IV: []byte("iv0"), Payload: []byte("p0")},
		}); err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}

		batch := make([]NewEvent, 0, 25)
		for i := 1; i <= 25; i++ {
			batch = append(batch, NewEvent{
				EventID:         fmt.Sprintf("u%d", i),
				ProtocolVersion: 1,
				IV:              []byte("iv"),
				Payload:         []byte("payload"),
			})
		}
		if _, err := st.AppendEvents(ctx, "grp-unlimited", token, batch, KnownPosition{}); err != nil {
			t.Fatalf("AppendEvents(unlimited) error = %v", err)
		}

		res, err := st.ListEvents(ctx, "grp-unlimited", token, 0, 50, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents(unlimited) error = %v", err)
		}
		if res.LimitReached || res.LastSeq != 26 || len(res.Events) != 26 {
			t.Fatalf("ListEvents(unlimited) = %+v, want LimitReached=false LastSeq=26 len=26", res)
		}
	})

	t.Run("ConcurrentWritesAtEventLimit", func(t *testing.T) {
		ctx := context.Background()
		clk := newFakeClock(time.Unix(1_700_000_000, 0))
		env := open(t, storeFactoryOptions{
			TTL:       time.Hour,
			MaxEvents: 5,
			Clock:     clk,
		})
		st := env.store
		token := testTokenHash("concurrent-limit-token")

		if _, err := st.CreateGroup(ctx, "grp-race-limit", token, []NewEvent{
			{EventID: "init", ProtocolVersion: 1, IV: []byte("iv0"), Payload: []byte("p0")},
		}); err != nil {
			t.Fatalf("CreateGroup() error = %v", err)
		}

		const workers = 8
		startCh := make(chan struct{})
		var (
			wg        sync.WaitGroup
			succeeded atomic.Int32
			limited   atomic.Int32
		)
		errCh := make(chan error, workers)

		for i := range workers {
			wg.Add(1)
			go func(id int) {
				defer wg.Done()
				<-startCh
				_, err := st.AppendEvents(ctx, "grp-race-limit", token, []NewEvent{
					{
						EventID:         fmt.Sprintf("w-%d", id),
						ProtocolVersion: 1,
						IV:              []byte("iv"),
						Payload:         []byte("payload"),
					},
				}, KnownPosition{})
				if errors.Is(err, ErrGroupEventLimitReached) {
					limited.Add(1)
					return
				}
				if err != nil {
					errCh <- err
					return
				}
				succeeded.Add(1)
			}(i)
		}

		close(startCh)
		wg.Wait()
		close(errCh)

		for err := range errCh {
			t.Fatalf("concurrent AppendEvents at limit failed: %v", err)
		}
		if succeeded.Load() != 4 || limited.Load() != 4 {
			t.Fatalf("succeeded=%d limited=%d, want succeeded=4 limited=4", succeeded.Load(), limited.Load())
		}

		res, err := st.ListEvents(ctx, "grp-race-limit", token, 0, 20, KnownPosition{})
		if err != nil {
			t.Fatalf("ListEvents() error = %v", err)
		}
		if !res.LimitReached || res.LastSeq != 5 || len(res.Events) != 5 {
			t.Fatalf("final ListEvents = %+v, want LimitReached=true LastSeq=5 len=5", res)
		}
	})
}
