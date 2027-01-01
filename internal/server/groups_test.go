package server_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/thurse93/fsplit/internal/server"
	"github.com/thurse93/fsplit/internal/store"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(t time.Time) *fakeClock {
	return &fakeClock{now: t}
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

type failingStore struct {
	store.Store
	err error
}

func (f *failingStore) CreateGroup(context.Context, string, []byte, []store.NewEvent) (store.CreateGroupResult, error) {
	return store.CreateGroupResult{}, f.err
}

func (f *failingStore) ListEvents(context.Context, string, []byte, int64, int, store.KnownPosition) (store.ListEventsResult, error) {
	return store.ListEventsResult{}, f.err
}

func (f *failingStore) AppendEvents(context.Context, string, []byte, []store.NewEvent, store.KnownPosition) (store.AppendEventsResult, error) {
	return store.AppendEventsResult{}, f.err
}

func newTestServerWithSQLite(t *testing.T, ttl time.Duration, clk *fakeClock) http.Handler {
	t.Helper()
	return newTestServerWithSQLiteLimit(t, ttl, 0, clk)
}

func newTestServerWithSQLiteLimit(t *testing.T, ttl time.Duration, maxEvents int, clk *fakeClock) http.Handler {
	t.Helper()

	st, err := store.OpenSQLite(context.Background(), store.SQLiteOptions{
		Path:      ":memory:",
		TTL:       ttl,
		MaxEvents: maxEvents,
		Now:       clk.Now,
	})
	if err != nil {
		t.Fatalf("OpenSQLite() error = %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	return server.New(
		testStaticFS(),
		st,
		server.WithGroupMaxEvents(maxEvents),
		server.WithLogger(discardLogger()),
	)
}

func makeGroupID(seed byte) string {
	b := bytes.Repeat([]byte{seed}, 16)
	return base64.RawURLEncoding.EncodeToString(b)
}

func makeAccessToken(seed byte) string {
	b := bytes.Repeat([]byte{seed}, 32)
	return base64.RawURLEncoding.EncodeToString(b)
}

func makeIV(seed byte) string {
	b := bytes.Repeat([]byte{seed}, 12)
	return base64.RawURLEncoding.EncodeToString(b)
}

func makePayload(size int, seed byte) string {
	b := bytes.Repeat([]byte{seed}, size)
	return base64.RawURLEncoding.EncodeToString(b)
}

func makeUUIDv4(n int) string {
	return fmt.Sprintf("550e8400-e29b-41d4-a716-%012x", n)
}

func makeEventMap(n int, payloadSize int) map[string]any {
	return map[string]any{
		"eventId": makeUUIDv4(n),
		"v":       1,
		"iv":      makeIV(byte(n + 1)),
		"payload": makePayload(payloadSize, byte(n+1)),
	}
}

func doJSONRequest(t *testing.T, h http.Handler, method, target, token string, body any) *httptest.ResponseRecorder {
	t.Helper()

	var buf bytes.Buffer
	if body != nil {
		if raw, ok := body.(string); ok {
			buf.WriteString(raw)
		} else if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode request body: %v", err)
		}
	}

	req := httptest.NewRequest(method, target, &buf)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
	}

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func decodeAPIError(t *testing.T, rec *httptest.ResponseRecorder) (string, string) {
	t.Helper()

	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q, want application/json", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}

	var env struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("invalid error JSON %q: %v", rec.Body.String(), err)
	}
	if env.Error.Code == "" || env.Error.Message == "" {
		t.Fatalf("incomplete error envelope: %+v", env)
	}
	return env.Error.Code, env.Error.Message
}

func TestCreateGroupIdempotencyAndConflict(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(1)
	tokenA := makeAccessToken(10)
	tokenB := makeAccessToken(20)

	ev1 := makeEventMap(1, 32)
	ev2 := makeEventMap(2, 32)
	ev3 := makeEventMap(3, 32)

	// First creation returns 201 Created.
	rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", tokenA, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1, ev2},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d; body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	if cors := rec.Header().Get("Access-Control-Allow-Origin"); cors != "" {
		t.Fatalf("unexpected CORS header: %q", cors)
	}

	var createResp struct {
		GroupID  string `json:"groupId"`
		Accepted []struct {
			EventID string `json:"eventId"`
			Seq     int64  `json:"seq"`
		} `json:"accepted"`
		LastSeq        int64 `json:"lastSeq"`
		LastActivityAt int64 `json:"lastActivityAt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createResp); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if createResp.LastActivityAt != clk.Now().Unix() {
		t.Fatalf("create lastActivityAt = %d, want %d", createResp.LastActivityAt, clk.Now().Unix())
	}
	if createResp.GroupID != groupID || createResp.LastSeq != 2 || len(createResp.Accepted) != 2 {
		t.Fatalf("createResp = %+v", createResp)
	}
	if createResp.Accepted[0].Seq != 1 || createResp.Accepted[1].Seq != 2 {
		t.Fatalf("accepted = %+v, want seqs [1, 2]", createResp.Accepted)
	}

	// Idempotent retry with matching token and initial event returns 200 OK and appends missing trailing events.
	retryRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", tokenA, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1, ev2, ev3},
	})
	if retryRec.Code != http.StatusOK {
		t.Fatalf("retry status = %d, want %d; body = %s", retryRec.Code, http.StatusOK, retryRec.Body.String())
	}
	if err := json.Unmarshal(retryRec.Body.Bytes(), &createResp); err != nil {
		t.Fatalf("decode retry response: %v", err)
	}
	if createResp.LastSeq != 3 || len(createResp.Accepted) != 3 || createResp.Accepted[2].Seq != 3 {
		t.Fatalf("retry createResp = %+v, want LastSeq=3 and 3 accepted items", createResp)
	}

	// Conflict when creating with a different access token.
	conflictTokenRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", tokenB, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1},
	})
	if conflictTokenRec.Code != http.StatusConflict {
		t.Fatalf("conflict token status = %d, want %d", conflictTokenRec.Code, http.StatusConflict)
	}
	if code, _ := decodeAPIError(t, conflictTokenRec); code != "group_conflict" {
		t.Fatalf("error code = %q, want group_conflict", code)
	}

	// Conflict when creating with a different initial event ID.
	conflictEventRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", tokenA, map[string]any{
		"groupId": groupID,
		"events":  []any{ev2},
	})
	if conflictEventRec.Code != http.StatusConflict {
		t.Fatalf("conflict event status = %d, want %d", conflictEventRec.Code, http.StatusConflict)
	}
	if code, _ := decodeAPIError(t, conflictEventRec); code != "group_conflict" {
		t.Fatalf("error code = %q, want group_conflict", code)
	}
}

func TestHistoryPositionContract(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)
	groupID := makeGroupID(0x31)
	token := makeAccessToken(0x32)
	firstEvent := makeEventMap(31, 32)

	createRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{firstEvent},
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want 201; body = %s", createRec.Code, createRec.Body.String())
	}
	var createBody struct {
		Accepted []struct {
			Seq     int64  `json:"seq"`
			SeqMark string `json:"seqMark"`
		} `json:"accepted"`
	}
	if err := json.Unmarshal(createRec.Body.Bytes(), &createBody); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if len(createBody.Accepted) != 1 || createBody.Accepted[0].Seq != 1 {
		t.Fatalf("create accepted = %+v, want one event at seq 1", createBody.Accepted)
	}
	mark, err := base64.RawURLEncoding.Strict().DecodeString(createBody.Accepted[0].SeqMark)
	if err != nil || len(mark) != store.SeqMarkBytes {
		t.Fatalf("create seqMark %q is not 16-byte Base64URL", createBody.Accepted[0].SeqMark)
	}

	omittedList := doJSONRequest(t, h, http.MethodGet,
		"/api/v1/groups/"+groupID+"/events?after=0", token, nil)
	zeroList := doJSONRequest(t, h, http.MethodGet,
		"/api/v1/groups/"+groupID+"/events?after=0&knownSeq=0", token, nil)
	if omittedList.Code != http.StatusOK || zeroList.Code != http.StatusOK ||
		!bytes.Equal(omittedList.Body.Bytes(), zeroList.Body.Bytes()) {
		t.Fatalf("unanchored pulls differ: omitted = %d %s, zero = %d %s",
			omittedList.Code, omittedList.Body.String(), zeroList.Code, zeroList.Body.String())
	}

	omittedPush := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token,
		map[string]any{"events": []any{firstEvent}})
	zeroPush := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token,
		map[string]any{"events": []any{firstEvent}, "knownPosition": map[string]any{"seq": 0}})
	if omittedPush.Code != http.StatusOK || zeroPush.Code != http.StatusOK ||
		!bytes.Equal(omittedPush.Body.Bytes(), zeroPush.Body.Bytes()) {
		t.Fatalf("unanchored pushes differ: omitted = %d %s, zero = %d %s",
			omittedPush.Code, omittedPush.Body.String(), zeroPush.Code, zeroPush.Body.String())
	}

	listTarget := "/api/v1/groups/" + groupID + "/events?after=0&knownSeq=1&knownSeqMark=" + createBody.Accepted[0].SeqMark
	listRec := doJSONRequest(t, h, http.MethodGet, listTarget, token, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want 200; body = %s", listRec.Code, listRec.Body.String())
	}
	var listBody struct {
		Events []struct {
			Seq     int64  `json:"seq"`
			SeqMark string `json:"seqMark"`
		} `json:"events"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if len(listBody.Events) != 1 || listBody.Events[0].SeqMark != createBody.Accepted[0].SeqMark {
		t.Fatalf("list seqMarks = %+v, want create seqMark %q", listBody.Events, createBody.Accepted[0].SeqMark)
	}

	wrongSeqMark := append([]byte(nil), mark...)
	wrongSeqMark[0] ^= 0xff
	encodedWrongMark := base64.RawURLEncoding.EncodeToString(wrongSeqMark)
	conflictList := doJSONRequest(t, h, http.MethodGet,
		"/api/v1/groups/"+groupID+"/events?after=0&knownSeq=1&knownSeqMark="+encodedWrongMark,
		token, nil)
	if conflictList.Code != http.StatusConflict {
		t.Fatalf("wrong-mark pull status = %d, want 409", conflictList.Code)
	}
	if code, _ := decodeAPIError(t, conflictList); code != "history_conflict" {
		t.Fatalf("wrong-mark pull code = %q, want history_conflict", code)
	}

	secondEvent := makeEventMap(32, 32)
	pushBody := map[string]any{
		"events": []any{secondEvent},
		"knownPosition": map[string]any{
			"seq":     1,
			"seqMark": encodedWrongMark,
		},
	}
	conflictPush := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, pushBody)
	if conflictPush.Code != http.StatusConflict {
		t.Fatalf("wrong-mark push status = %d, want 409", conflictPush.Code)
	}
	if code, _ := decodeAPIError(t, conflictPush); code != "history_conflict" {
		t.Fatalf("wrong-mark push code = %q, want history_conflict", code)
	}

	pushBody["knownPosition"] = map[string]any{
		"seq":     1,
		"seqMark": createBody.Accepted[0].SeqMark,
	}
	pushRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, pushBody)
	if pushRec.Code != http.StatusOK {
		t.Fatalf("valid push status = %d, want 200; body = %s", pushRec.Code, pushRec.Body.String())
	}
	var pushResponse struct {
		Accepted []struct {
			Seq     int64  `json:"seq"`
			SeqMark string `json:"seqMark"`
		} `json:"accepted"`
	}
	if err := json.Unmarshal(pushRec.Body.Bytes(), &pushResponse); err != nil {
		t.Fatalf("decode push response: %v", err)
	}
	if len(pushResponse.Accepted) != 1 || pushResponse.Accepted[0].Seq != 2 {
		t.Fatalf("push accepted = %+v, want one event at seq 2", pushResponse.Accepted)
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(pushResponse.Accepted[0].SeqMark)
	if err != nil || len(decoded) != store.SeqMarkBytes {
		t.Fatalf("push seqMark %q is not 16-byte Base64URL", pushResponse.Accepted[0].SeqMark)
	}

	invalidKnownPosition := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events":        []any{makeEventMap(33, 32)},
		"knownPosition": map[string]any{"seq": 0, "seqMark": createBody.Accepted[0].SeqMark},
	})
	if invalidKnownPosition.Code != http.StatusBadRequest {
		t.Fatalf("position-zero-with-mark status = %d, want 400", invalidKnownPosition.Code)
	}
}

func TestAppendEventsRejectsBodyOver128KiB(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(10)
	token := makeAccessToken(21)

	// Create group with an initial event.
	createRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{makeEventMap(1, 32)},
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want %d; body = %s", createRec.Code, http.StatusCreated, createRec.Body.String())
	}

	// Build a batch of 13 individually valid 8 KiB events (<= 40 events) whose serialized JSON body exceeds 128 KiB.
	const oversizedBatchCount = 13
	oversizedEvents := make([]any, oversizedBatchCount)
	for i := range oversizedBatchCount {
		oversizedEvents[i] = makeEventMap(i+2, 8192)
	}
	oversizedPayload := map[string]any{"events": oversizedEvents}
	rawOversized, err := json.Marshal(oversizedPayload)
	if err != nil {
		t.Fatalf("marshal oversized batch: %v", err)
	}
	if len(rawOversized) <= 128<<10 {
		t.Fatalf("serialized batch size = %d bytes, want > %d bytes", len(rawOversized), 128<<10)
	}

	rec413 := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, string(rawOversized))
	if rec413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized multi-event append status = %d, want %d; body = %s", rec413.Code, http.StatusRequestEntityTooLarge, rec413.Body.String())
	}
	if code, _ := decodeAPIError(t, rec413); code != "payload_too_large" {
		t.Fatalf("error code = %q, want payload_too_large", code)
	}

	// Verify no events from the rejected batch were persisted.
	listRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0", token, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want %d", listRec.Code, http.StatusOK)
	}
	var listResp struct {
		Events  []any `json:"events"`
		LastSeq int64 `json:"lastSeq"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if listResp.LastSeq != 1 || len(listResp.Events) != 1 {
		t.Fatalf("after 413 listResp = %+v, want LastSeq=1 and 1 event", listResp)
	}

	// A smaller split of the same 8 KiB events (<= 96 KiB client budget) succeeds.
	splitRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": oversizedEvents[:8],
	})
	if splitRec.Code != http.StatusOK {
		t.Fatalf("split append status = %d, want %d; body = %s", splitRec.Code, http.StatusOK, splitRec.Body.String())
	}
}

func TestAuthAndAntiEnumeration(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(2)
	missingGroupID := makeGroupID(3)
	token := makeAccessToken(11)
	wrongToken := makeAccessToken(12)

	// Create one existing group.
	rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{makeEventMap(1, 32)},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup create status = %d, want %d", rec.Code, http.StatusCreated)
	}

	// Missing or malformed Authorization header returns 401 on all group endpoints.
	badAuthHeaders := []string{
		"",
		"Basic dXNlcjpwYXNz",
		"Bearer",
		"Bearer short",
		"Bearer " + strings.Repeat("A", 42) + "=", // padding not allowed
		"Bearer " + strings.Repeat("A", 42) + "B", // non-canonical trailing bits
		"Bearer  " + token,                        // extra leading space
		"Bearer +" + token[1:],                    // standard base64 char not allowed
	}

	endpoints := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/groups"},
		{http.MethodGet, "/api/v1/groups/" + groupID + "/events"},
		{http.MethodPost, "/api/v1/groups/" + groupID + "/events"},
	}

	for _, ep := range endpoints {
		for _, authHeader := range badAuthHeaders {
			req := httptest.NewRequest(ep.method, ep.path, strings.NewReader(`{}`))
			if authHeader != "" {
				req.Header.Set("Authorization", authHeader)
			}
			if ep.method == http.MethodPost {
				req.Header.Set("Content-Type", "application/json")
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("%s %s with auth %q: status = %d, want %d", ep.method, ep.path, authHeader, rec.Code, http.StatusUnauthorized)
			}
			if code, _ := decodeAPIError(t, rec); code != "unauthorized" {
				t.Fatalf("error code = %q, want unauthorized", code)
			}
		}
	}

	// Anti-enumeration: wrong token on existing group produces the exact same 404 as a missing group.
	antiEnumCases := []struct {
		name   string
		method string
		path   string
		token  string
		body   any
	}{
		{"GET missing group", http.MethodGet, "/api/v1/groups/" + missingGroupID + "/events", token, nil},
		{"GET wrong token", http.MethodGet, "/api/v1/groups/" + groupID + "/events", wrongToken, nil},
		{"POST missing group", http.MethodPost, "/api/v1/groups/" + missingGroupID + "/events", token, map[string]any{"events": []any{makeEventMap(2, 32)}}},
		{"POST wrong token", http.MethodPost, "/api/v1/groups/" + groupID + "/events", wrongToken, map[string]any{"events": []any{makeEventMap(2, 32)}}},
	}

	for _, tc := range antiEnumCases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doJSONRequest(t, h, tc.method, tc.path, tc.token, tc.body)
			if rec.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, http.StatusNotFound, rec.Body.String())
			}
			if code, _ := decodeAPIError(t, rec); code != "group_not_found" {
				t.Fatalf("error code = %q, want group_not_found", code)
			}
		})
	}
}

func TestAppendEventsIdempotencyZombieProtectionAndTTL(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	clk := newFakeClock(start)
	h := newTestServerWithSQLite(t, 60*time.Second, clk)

	groupID := makeGroupID(4)
	ghostGroupID := makeGroupID(5)
	token := makeAccessToken(15)

	ev1 := makeEventMap(1, 32)
	ev2 := makeEventMap(2, 32)
	ev3 := makeEventMap(3, 32)

	// Zombie-group protection: pushing to an unknown group fails with 404 and does not create it.
	ghostRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+ghostGroupID+"/events", token, map[string]any{
		"events": []any{ev1},
	})
	if ghostRec.Code != http.StatusNotFound {
		t.Fatalf("ghost push status = %d, want %d", ghostRec.Code, http.StatusNotFound)
	}
	if getGhost := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+ghostGroupID+"/events", token, nil); getGhost.Code != http.StatusNotFound {
		t.Fatalf("ghost get status = %d, want %d", getGhost.Code, http.StatusNotFound)
	}

	// Create group at t=0.
	if rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want %d", rec.Code, http.StatusCreated)
	}

	// Pure duplicate push at t=+30s succeeds idempotently and does NOT extend TTL.
	clk.Advance(30 * time.Second)
	dupRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev1},
	})
	if dupRec.Code != http.StatusOK {
		t.Fatalf("duplicate push status = %d, want %d", dupRec.Code, http.StatusOK)
	}
	var appendResp struct {
		Accepted []struct {
			EventID string `json:"eventId"`
			Seq     int64  `json:"seq"`
		} `json:"accepted"`
		LastSeq        int64 `json:"lastSeq"`
		LastActivityAt int64 `json:"lastActivityAt"`
	}
	if err := json.Unmarshal(dupRec.Body.Bytes(), &appendResp); err != nil {
		t.Fatalf("decode duplicate push response: %v", err)
	}
	if appendResp.LastSeq != 1 || len(appendResp.Accepted) != 1 || appendResp.Accepted[0].Seq != 1 {
		t.Fatalf("duplicate appendResp = %+v", appendResp)
	}
	if appendResp.LastActivityAt != start.Unix() {
		t.Fatalf("duplicate lastActivityAt = %d, want %d", appendResp.LastActivityAt, start.Unix())
	}

	// Read at t=+50s also does NOT extend TTL.
	clk.Advance(20 * time.Second)
	getRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events", token, nil)
	if getRec.Code != http.StatusOK {
		t.Fatalf("get at +50s status = %d, want %d", getRec.Code, http.StatusOK)
	}
	var listResp struct {
		LastActivityAt int64 `json:"lastActivityAt"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if listResp.LastActivityAt != start.Unix() {
		t.Fatalf("list lastActivityAt = %d, want %d", listResp.LastActivityAt, start.Unix())
	}

	// Push new event (with duplicate + in-batch duplicate) at t=+55s extends TTL to t=+115s.
	clk.Advance(5 * time.Second)
	mixRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev1, ev2, ev2},
	})
	if mixRec.Code != http.StatusOK {
		t.Fatalf("mixed push status = %d, want %d; body = %s", mixRec.Code, http.StatusOK, mixRec.Body.String())
	}
	if err := json.Unmarshal(mixRec.Body.Bytes(), &appendResp); err != nil {
		t.Fatalf("decode mixed push response: %v", err)
	}
	if appendResp.LastSeq != 2 || len(appendResp.Accepted) != 3 {
		t.Fatalf("mixed appendResp = %+v", appendResp)
	}
	if appendResp.LastActivityAt != clk.Now().Unix() {
		t.Fatalf("mixed lastActivityAt = %d, want %d", appendResp.LastActivityAt, clk.Now().Unix())
	}
	if appendResp.Accepted[0].Seq != 1 || appendResp.Accepted[1].Seq != 2 || appendResp.Accepted[2].Seq != 2 {
		t.Fatalf("mixed accepted seqs = %+v, want [1, 2, 2]", appendResp.Accepted)
	}

	// At t=+70s (past original t=0+60s, within t=55+60s), group is still alive because ev2 bumped last_activity_at.
	clk.Advance(15 * time.Second)
	if getRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events", token, nil); getRec.Code != http.StatusOK {
		t.Fatalf("get at +70s status = %d, want %d", getRec.Code, http.StatusOK)
	}

	// At t=+116s (past t=55+60s), group is expired: both GET and POST return 404 (no zombie recreation).
	clk.Advance(46 * time.Second)
	if getRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events", token, nil); getRec.Code != http.StatusNotFound {
		t.Fatalf("expired get status = %d, want %d", getRec.Code, http.StatusNotFound)
	}
	if pushRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev3},
	}); pushRec.Code != http.StatusNotFound {
		t.Fatalf("expired push status = %d, want %d", pushRec.Code, http.StatusNotFound)
	}
}

func TestGroupEventLimitEnforcement(t *testing.T) {
	start := time.Unix(1_700_000_000, 0)
	clk := newFakeClock(start)
	h := newTestServerWithSQLiteLimit(t, 60*time.Second, 3, clk)

	groupID := makeGroupID(13)
	oversizedGroupID := makeGroupID(14)
	token := makeAccessToken(24)
	wrongToken := makeAccessToken(25)

	ev1 := makeEventMap(1, 24)
	ev2 := makeEventMap(2, 24)
	ev3 := makeEventMap(3, 24)
	ev4 := makeEventMap(4, 24)

	type listResp struct {
		Events       []any `json:"events"`
		LastSeq      int64 `json:"lastSeq"`
		HasMore      bool  `json:"hasMore"`
		LimitReached bool  `json:"limitReached"`
	}
	type appendResp struct {
		LastSeq      int64 `json:"lastSeq"`
		LimitReached bool  `json:"limitReached"`
	}

	// Creating a group with more events than the limit fails atomically with 409 group_event_limit_reached.
	overCreateRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": oversizedGroupID,
		"events":  []any{ev1, ev2, ev3, ev4},
	})
	if overCreateRec.Code != http.StatusConflict {
		t.Fatalf("over-limit create status = %d, want %d; body = %s", overCreateRec.Code, http.StatusConflict, overCreateRec.Body.String())
	}
	if code, _ := decodeAPIError(t, overCreateRec); code != "group_event_limit_reached" {
		t.Fatalf("error code = %q, want group_event_limit_reached", code)
	}
	if checkMissing := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+oversizedGroupID+"/events", token, nil); checkMissing.Code != http.StatusNotFound {
		t.Fatalf("rolled-back group GET status = %d, want %d", checkMissing.Code, http.StatusNotFound)
	}

	// Create group below limit (1/3).
	if rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want %d; body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}

	// Below limit: GET explicitly returns limitReached: false.
	listBelowRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0", token, nil)
	if listBelowRec.Code != http.StatusOK {
		t.Fatalf("list below limit status = %d, want %d", listBelowRec.Code, http.StatusOK)
	}
	if !strings.Contains(listBelowRec.Body.String(), `"limitReached":false`) {
		t.Fatalf("list below limit body = %s, want explicit limitReached:false", listBelowRec.Body.String())
	}

	// Batch that would cross the limit (1 + 3 = 4 > 3) is rejected atomically.
	overBatchRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev2, ev3, ev4},
	})
	if overBatchRec.Code != http.StatusConflict {
		t.Fatalf("over-limit append status = %d, want %d; body = %s", overBatchRec.Code, http.StatusConflict, overBatchRec.Body.String())
	}
	if code, _ := decodeAPIError(t, overBatchRec); code != "group_event_limit_reached" {
		t.Fatalf("error code = %q, want group_event_limit_reached", code)
	}

	// Fill up to exact limit (1 + 2 = 3).
	exactRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev2, ev3},
	})
	if exactRec.Code != http.StatusOK {
		t.Fatalf("exact-limit append status = %d, want %d; body = %s", exactRec.Code, http.StatusOK, exactRec.Body.String())
	}
	var exactResp appendResp
	if err := json.Unmarshal(exactRec.Body.Bytes(), &exactResp); err != nil {
		t.Fatalf("decode exact-limit append response: %v", err)
	}
	if !exactResp.LimitReached || exactResp.LastSeq != 3 {
		t.Fatalf("exact-limit append response = %+v, want LimitReached=true LastSeq=3", exactResp)
	}

	// At limit: GET remains readable and reports limitReached: true.
	listFullRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0", token, nil)
	if listFullRec.Code != http.StatusOK {
		t.Fatalf("list full group status = %d, want %d", listFullRec.Code, http.StatusOK)
	}
	var fullResp listResp
	if err := json.Unmarshal(listFullRec.Body.Bytes(), &fullResp); err != nil {
		t.Fatalf("decode full list response: %v", err)
	}
	if !fullResp.LimitReached || fullResp.LastSeq != 3 || len(fullResp.Events) != 3 {
		t.Fatalf("full listResp = %+v, want LimitReached=true LastSeq=3 len=3", fullResp)
	}

	// New event on full group returns 409 group_event_limit_reached.
	fullPushRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev4},
	})
	if fullPushRec.Code != http.StatusConflict {
		t.Fatalf("push on full group status = %d, want %d", fullPushRec.Code, http.StatusConflict)
	}
	if code, _ := decodeAPIError(t, fullPushRec); code != "group_event_limit_reached" {
		t.Fatalf("error code = %q, want group_event_limit_reached", code)
	}

	// Pure idempotent retries (both AppendEvents and CreateGroup) stay 200 OK even when full.
	dupAppendRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev1, ev2, ev3},
	})
	if dupAppendRec.Code != http.StatusOK {
		t.Fatalf("idempotent append retry on full group status = %d, want %d", dupAppendRec.Code, http.StatusOK)
	}
	dupCreateRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1, ev2},
	})
	if dupCreateRec.Code != http.StatusOK {
		t.Fatalf("idempotent create retry on full group status = %d, want %d", dupCreateRec.Code, http.StatusOK)
	}
	overCreateRetryRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{ev1, ev4},
	})
	if overCreateRetryRec.Code != http.StatusConflict {
		t.Fatalf("create retry adding over limit status = %d, want %d", overCreateRetryRec.Code, http.StatusConflict)
	}
	if code, _ := decodeAPIError(t, overCreateRetryRec); code != "group_event_limit_reached" {
		t.Fatalf("error code = %q, want group_event_limit_reached", code)
	}

	// Anti-enumeration: wrong token on full group still yields 404 group_not_found.
	wrongTokenRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", wrongToken, map[string]any{
		"events": []any{ev4},
	})
	if wrongTokenRec.Code != http.StatusNotFound {
		t.Fatalf("wrong token push on full group status = %d, want %d", wrongTokenRec.Code, http.StatusNotFound)
	}
	if code, _ := decodeAPIError(t, wrongTokenRec); code != "group_not_found" {
		t.Fatalf("error code = %q, want group_not_found", code)
	}

	// After TTL expires, full group returns 404 on both GET and POST.
	clk.Advance(61 * time.Second)
	if expiredGet := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events", token, nil); expiredGet.Code != http.StatusNotFound {
		t.Fatalf("expired full group GET status = %d, want %d", expiredGet.Code, http.StatusNotFound)
	}
	if expiredPost := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{ev4},
	}); expiredPost.Code != http.StatusNotFound {
		t.Fatalf("expired full group POST status = %d, want %d", expiredPost.Code, http.StatusNotFound)
	}
}

func TestListEventsPaginationAndQueryValidation(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(6)
	token := makeAccessToken(16)

	if rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{makeEventMap(1, 24), makeEventMap(2, 24), makeEventMap(3, 24)},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want %d", rec.Code, http.StatusCreated)
	}

	type listResp struct {
		Events []struct {
			Seq     int64  `json:"seq"`
			EventID string `json:"eventId"`
			V       int    `json:"v"`
			IV      string `json:"iv"`
			Payload string `json:"payload"`
		} `json:"events"`
		LastSeq      int64 `json:"lastSeq"`
		HasMore      bool  `json:"hasMore"`
		LimitReached bool  `json:"limitReached"`
	}

	// Page 1: limit=2
	rec1 := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0&limit=2", token, nil)
	if rec1.Code != http.StatusOK {
		t.Fatalf("page 1 status = %d, want %d", rec1.Code, http.StatusOK)
	}
	var p1 listResp
	if err := json.Unmarshal(rec1.Body.Bytes(), &p1); err != nil {
		t.Fatalf("decode page 1: %v", err)
	}
	if len(p1.Events) != 2 || !p1.HasMore || p1.LastSeq != 3 || p1.LimitReached || p1.Events[0].Seq != 1 || p1.Events[1].Seq != 2 {
		t.Fatalf("page 1 = %+v", p1)
	}

	// Page 2: after=2&limit=2
	rec2 := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=2&limit=2", token, nil)
	if rec2.Code != http.StatusOK {
		t.Fatalf("page 2 status = %d, want %d", rec2.Code, http.StatusOK)
	}
	var p2 listResp
	if err := json.Unmarshal(rec2.Body.Bytes(), &p2); err != nil {
		t.Fatalf("decode page 2: %v", err)
	}
	if len(p2.Events) != 1 || p2.HasMore || p2.LastSeq != 3 || p2.LimitReached || p2.Events[0].Seq != 3 {
		t.Fatalf("page 2 = %+v", p2)
	}

	// Page 3: after=3 returns [] (not null)
	rec3 := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=3", token, nil)
	if rec3.Code != http.StatusOK {
		t.Fatalf("page 3 status = %d, want %d", rec3.Code, http.StatusOK)
	}
	if !strings.Contains(rec3.Body.String(), `"events":[]`) {
		t.Fatalf("empty events body = %s, want empty JSON array []", rec3.Body.String())
	}

	// Invalid query parameters return 400 Bad Request.
	badQueries := []string{
		"?after=-1",
		"?after=abc",
		"?after=",
		"?after=0&after=1",
		"?limit=0",
		"?limit=-5",
		"?limit=201",
		"?limit=abc",
		"?limit=",
		"?limit=10&limit=20",
	}
	for _, q := range badQueries {
		rec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events"+q, token, nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("query %q status = %d, want %d", q, rec.Code, http.StatusBadRequest)
		}
		if code, _ := decodeAPIError(t, rec); code != "invalid_request" {
			t.Fatalf("query %q error code = %q, want invalid_request", q, code)
		}
	}
}

func TestListEventsDefaultAndMaxLimit200(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(11)
	token := makeAccessToken(22)

	// Seed 201 events (1 initial + 5 batches of 40) to test the 200-event pull boundary.
	if rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  []any{makeEventMap(1, 24)},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want %d", rec.Code, http.StatusCreated)
	}

	nextID := 2
	for range 5 {
		batch := make([]any, 40)
		for i := range 40 {
			batch[i] = makeEventMap(nextID, 24)
			nextID++
		}
		if rec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
			"events": batch,
		}); rec.Code != http.StatusOK {
			t.Fatalf("append batch status = %d, want %d; body = %s", rec.Code, http.StatusOK, rec.Body.String())
		}
	}

	type listResp struct {
		Events []struct {
			Seq int64 `json:"seq"`
		} `json:"events"`
		LastSeq int64 `json:"lastSeq"`
		HasMore bool  `json:"hasMore"`
	}

	// Default limit returns exactly 200 events with hasMore=true.
	defaultRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0", token, nil)
	if defaultRec.Code != http.StatusOK {
		t.Fatalf("default list status = %d, want %d", defaultRec.Code, http.StatusOK)
	}
	var p1 listResp
	if err := json.Unmarshal(defaultRec.Body.Bytes(), &p1); err != nil {
		t.Fatalf("decode default page: %v", err)
	}
	if len(p1.Events) != 200 || !p1.HasMore || p1.LastSeq != 201 || p1.Events[0].Seq != 1 || p1.Events[199].Seq != 200 {
		t.Fatalf("default page = len:%d hasMore:%v lastSeq:%d", len(p1.Events), p1.HasMore, p1.LastSeq)
	}

	// Explicit limit=200 succeeds and drains the final event.
	maxRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=200&limit=200", token, nil)
	if maxRec.Code != http.StatusOK {
		t.Fatalf("limit=200 status = %d, want %d", maxRec.Code, http.StatusOK)
	}
	var p2 listResp
	if err := json.Unmarshal(maxRec.Body.Bytes(), &p2); err != nil {
		t.Fatalf("decode second page: %v", err)
	}
	if len(p2.Events) != 1 || p2.HasMore || p2.LastSeq != 201 || p2.Events[0].Seq != 201 {
		t.Fatalf("second page = %+v", p2)
	}
}

func TestRequestLimitsAndValidation(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(7)
	token := makeAccessToken(17)

	// Missing or invalid Content-Type returns 415 Unsupported Media Type.
	for _, ct := range []string{"", "text/plain", "application/json; charset=iso-8859-1"} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer "+token)
		if ct != "" {
			req.Header.Set("Content-Type", ct)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("Content-Type %q status = %d, want %d", ct, rec.Code, http.StatusUnsupportedMediaType)
		}
		if code, _ := decodeAPIError(t, rec); code != "unsupported_media_type" {
			t.Fatalf("error code = %q, want unsupported_media_type", code)
		}
	}

	// Request body exceeding 128 KiB returns 413 Payload Too Large.
	oversizedBody := `{"groupId":"` + groupID + `","events":[{"eventId":"` + makeUUIDv4(1) + `","v":1,"iv":"` + makeIV(1) + `","payload":"` + strings.Repeat("A", 131073) + `"}]}`
	rec413 := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, oversizedBody)
	if rec413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized create status = %d, want %d", rec413.Code, http.StatusRequestEntityTooLarge)
	}
	if code, _ := decodeAPIError(t, rec413); code != "payload_too_large" {
		t.Fatalf("error code = %q, want payload_too_large", code)
	}

	// Boundary: single event with exact 8 KiB (8192 bytes) decoded payload succeeds.
	maxPayloadGroupID := makeGroupID(8)
	recMaxPayload := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": maxPayloadGroupID,
		"events":  []any{makeEventMap(1, 8192)},
	})
	if recMaxPayload.Code != http.StatusCreated {
		t.Fatalf("exact 8 KiB payload status = %d, want %d; body = %s", recMaxPayload.Code, http.StatusCreated, recMaxPayload.Body.String())
	}

	// Boundary: 40 events in a single batch succeeds.
	fortyEvents := make([]any, 40)
	for i := range 40 {
		fortyEvents[i] = makeEventMap(i+1, 32)
	}
	rec40 := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events":  fortyEvents,
	})
	if rec40.Code != http.StatusCreated {
		t.Fatalf("40-event batch status = %d, want %d; body = %s", rec40.Code, http.StatusCreated, rec40.Body.String())
	}

	// Oversized body on append endpoint also returns 413.
	oversizedAppend := `{"events":[{"eventId":"` + makeUUIDv4(99) + `","v":1,"iv":"` + makeIV(1) + `","payload":"` + strings.Repeat("A", 131073) + `"}]}`
	recAppend413 := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, oversizedAppend)
	if recAppend413.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized append status = %d, want %d", recAppend413.Code, http.StatusRequestEntityTooLarge)
	}
	if code, _ := decodeAPIError(t, recAppend413); code != "payload_too_large" {
		t.Fatalf("error code = %q, want payload_too_large", code)
	}

	// 41 events in a single batch is rejected with 400 Bad Request.
	fortyOneEvents := make([]any, 41)
	for i := range 41 {
		fortyOneEvents[i] = makeEventMap(i+100, 32)
	}

	// Validation failure cases -> 400 Bad Request.
	badRequests := []struct {
		name   string
		method string
		path   string
		body   any
	}{
		{"empty body", http.MethodPost, "/api/v1/groups", ""},
		{"malformed json", http.MethodPost, "/api/v1/groups", "{"},
		{"null json", http.MethodPost, "/api/v1/groups", "null"},
		{"unknown field", http.MethodPost, "/api/v1/groups", map[string]any{"groupId": makeGroupID(9), "events": []any{makeEventMap(1, 32)}, "extra": true}},
		{"trailing json", http.MethodPost, "/api/v1/groups", `{"groupId":"` + makeGroupID(9) + `","events":[{"eventId":"` + makeUUIDv4(1) + `","v":1,"iv":"` + makeIV(1) + `","payload":"` + makePayload(32, 1) + `"}]}{}`},
		{"invalid groupId in body", http.MethodPost, "/api/v1/groups", map[string]any{"groupId": "not-valid", "events": []any{makeEventMap(1, 32)}}},
		{"non-canonical groupId", http.MethodPost, "/api/v1/groups", map[string]any{"groupId": strings.Repeat("A", 21) + "B", "events": []any{makeEventMap(1, 32)}}},
		{"invalid groupId in GET path", http.MethodGet, "/api/v1/groups/not-valid/events", nil},
		{"invalid groupId in POST path", http.MethodPost, "/api/v1/groups/not-valid/events", map[string]any{"events": []any{makeEventMap(1, 32)}}},
		{"0 events", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{}}},
		{"41 events", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": fortyOneEvents}},
		{"payload 8193 bytes", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{makeEventMap(200, 8193)}}},
		{"payload too short (16 bytes)", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{makeEventMap(201, 16)}}},
		{"payload invalid base64url", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": makeUUIDv4(202), "v": 1, "iv": makeIV(1), "payload": makePayload(32, 1) + "="}}}},
		{"uppercase eventId", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": strings.ToUpper(makeUUIDv4(203)), "v": 1, "iv": makeIV(1), "payload": makePayload(32, 1)}}}},
		{"non-v4 uuid", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": "550e8400-e29b-11d4-a716-446655440000", "v": 1, "iv": makeIV(1), "payload": makePayload(32, 1)}}}},
		{"invalid uuid variant", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": "550e8400-e29b-41d4-c716-446655440000", "v": 1, "iv": makeIV(1), "payload": makePayload(32, 1)}}}},
		{"unsupported version 2", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": makeUUIDv4(204), "v": 2, "iv": makeIV(1), "payload": makePayload(32, 1)}}}},
		{"missing version", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": makeUUIDv4(205), "iv": makeIV(1), "payload": makePayload(32, 1)}}}},
		{"invalid iv length", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{map[string]any{"eventId": makeUUIDv4(206), "v": 1, "iv": "short", "payload": makePayload(32, 1)}}}},
	}

	for _, tc := range badRequests {
		t.Run(tc.name, func(t *testing.T) {
			rec := doJSONRequest(t, h, tc.method, tc.path, token, tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want %d; body = %s", rec.Code, http.StatusBadRequest, rec.Body.String())
			}
			if code, _ := decodeAPIError(t, rec); code != "invalid_request" {
				t.Fatalf("error code = %q, want invalid_request", code)
			}
		})
	}
}

func TestInternalStoreErrorsDoNotLeakDetails(t *testing.T) {
	h := server.New(
		testStaticFS(),
		&failingStore{err: errors.New("sqlite disk full secret detail")},
		server.WithLogger(discardLogger()),
	)

	groupID := makeGroupID(9)
	token := makeAccessToken(19)

	cases := []struct {
		name   string
		method string
		path   string
		body   any
	}{
		{"create", http.MethodPost, "/api/v1/groups", map[string]any{"groupId": groupID, "events": []any{makeEventMap(1, 32)}}},
		{"list", http.MethodGet, "/api/v1/groups/" + groupID + "/events", nil},
		{"append", http.MethodPost, "/api/v1/groups/" + groupID + "/events", map[string]any{"events": []any{makeEventMap(2, 32)}}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := doJSONRequest(t, h, tc.method, tc.path, token, tc.body)
			if rec.Code != http.StatusInternalServerError {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusInternalServerError)
			}
			code, msg := decodeAPIError(t, rec)
			if code != "internal_error" {
				t.Fatalf("error code = %q, want internal_error", code)
			}
			if strings.Contains(msg, "sqlite") || strings.Contains(msg, "secret detail") {
				t.Fatalf("internal error message leaked details: %q", msg)
			}
		})
	}
}

func TestEventBinaryWireRoundTrip(t *testing.T) {
	clk := newFakeClock(time.Unix(1_700_000_000, 0))
	h := newTestServerWithSQLite(t, 24*time.Hour, clk)

	groupID := makeGroupID(12)
	token := makeAccessToken(23)

	// Raw byte patterns that exercise 0x00, 0xff, and both '-' and '_' in Base64URL encoding.
	rawIV1 := []byte{0x00, 0xfb, 0xff, 0x3e, 0x3f, 0x80, 0x7f, 0xbe, 0xef, 0x01, 0x02, 0xff}
	rawPayload1 := []byte{
		0x00, 0xfb, 0xff, 0xfe, 0x3e, 0x3f, 0x00, 0x11,
		0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99,
		0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
	}
	rawIV2 := []byte{0xff, 0xfe, 0xfd, 0xfc, 0x00, 0x00, 0x00, 0x01, 0xfb, 0x3e, 0x3f, 0x00}
	rawPayload2 := []byte{
		0xff, 0x00, 0xfb, 0x3e, 0x3f, 0xde, 0xad, 0xbe,
		0xef, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
		0x07, 0x08, 0x09,
	}

	wantIV1 := base64.RawURLEncoding.EncodeToString(rawIV1)
	wantPayload1 := base64.RawURLEncoding.EncodeToString(rawPayload1)
	wantIV2 := base64.RawURLEncoding.EncodeToString(rawIV2)
	wantPayload2 := base64.RawURLEncoding.EncodeToString(rawPayload2)

	createRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups", token, map[string]any{
		"groupId": groupID,
		"events": []any{
			map[string]any{
				"eventId": makeUUIDv4(1),
				"v":       1,
				"iv":      wantIV1,
				"payload": wantPayload1,
			},
		},
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want %d; body = %s", createRec.Code, http.StatusCreated, createRec.Body.String())
	}

	appendRec := doJSONRequest(t, h, http.MethodPost, "/api/v1/groups/"+groupID+"/events", token, map[string]any{
		"events": []any{
			map[string]any{
				"eventId": makeUUIDv4(2),
				"v":       1,
				"iv":      wantIV2,
				"payload": wantPayload2,
			},
		},
	})
	if appendRec.Code != http.StatusOK {
		t.Fatalf("append status = %d, want %d; body = %s", appendRec.Code, http.StatusOK, appendRec.Body.String())
	}

	listRec := doJSONRequest(t, h, http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0", token, nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status = %d, want %d; body = %s", listRec.Code, http.StatusOK, listRec.Body.String())
	}

	var listResp struct {
		Events []struct {
			Seq     int64  `json:"seq"`
			EventID string `json:"eventId"`
			V       int    `json:"v"`
			IV      string `json:"iv"`
			Payload string `json:"payload"`
		} `json:"events"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if len(listResp.Events) != 2 {
		t.Fatalf("len(events) = %d, want 2", len(listResp.Events))
	}

	if listResp.Events[0].IV != wantIV1 || listResp.Events[0].Payload != wantPayload1 {
		t.Fatalf("event[0] wire mismatch: got (iv=%q, payload=%q), want (iv=%q, payload=%q)",
			listResp.Events[0].IV, listResp.Events[0].Payload, wantIV1, wantPayload1)
	}
	if listResp.Events[1].IV != wantIV2 || listResp.Events[1].Payload != wantPayload2 {
		t.Fatalf("event[1] wire mismatch: got (iv=%q, payload=%q), want (iv=%q, payload=%q)",
			listResp.Events[1].IV, listResp.Events[1].Payload, wantIV2, wantPayload2)
	}
}
