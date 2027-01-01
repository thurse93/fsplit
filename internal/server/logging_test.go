package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/thurse93/fsplit/internal/store"
)

type logRecord map[string]any

func newTestLogger(level slog.Level) (*slog.Logger, *bytes.Buffer) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{
		Level: level,
	}))
	return logger, &buf
}

func parseLogRecords(t *testing.T, buf *bytes.Buffer) []logRecord {
	t.Helper()

	raw := strings.TrimSpace(buf.String())
	if raw == "" {
		return nil
	}

	lines := strings.Split(raw, "\n")
	records := make([]logRecord, 0, len(lines))
	for _, line := range lines {
		var rec logRecord
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("failed to parse JSON log line %q: %v", line, err)
		}
		records = append(records, rec)
	}
	return records
}

func testStaticFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><html><body>fsplit</body></html>")},
	}
}

func testGroupID(seed byte) string {
	b := bytes.Repeat([]byte{seed}, groupIDBytes)
	return base64.RawURLEncoding.EncodeToString(b)
}

func testAccessToken(seed byte) string {
	b := bytes.Repeat([]byte{seed}, accessTokenBytes)
	return base64.RawURLEncoding.EncodeToString(b)
}

func testIV(seed byte) string {
	b := bytes.Repeat([]byte{seed}, ivBytes)
	return base64.RawURLEncoding.EncodeToString(b)
}

func testPayload(seed byte, size int) string {
	b := bytes.Repeat([]byte{seed}, size)
	return base64.RawURLEncoding.EncodeToString(b)
}

func openMemoryStore(t *testing.T) *store.SQLiteStore {
	t.Helper()
	st, err := store.OpenSQLite(context.Background(), store.SQLiteOptions{
		Path: ":memory:",
		TTL:  365 * 24 * time.Hour,
	})
	if err != nil {
		t.Fatalf("OpenSQLite(:memory:) failed: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

type stubStore struct {
	createFn func(ctx context.Context, groupID string, accessTokenHash []byte, events []store.NewEvent) (store.CreateGroupResult, error)
	listFn   func(ctx context.Context, groupID string, accessTokenHash []byte, afterSeq int64, limit int, known ...store.KnownPosition) (store.ListEventsResult, error)
	appendFn func(ctx context.Context, groupID string, accessTokenHash []byte, events []store.NewEvent, known ...store.KnownPosition) (store.AppendEventsResult, error)
	pingFn   func(ctx context.Context) error
}

func (s *stubStore) CreateGroup(ctx context.Context, groupID string, accessTokenHash []byte, events []store.NewEvent) (store.CreateGroupResult, error) {
	if s.createFn != nil {
		return s.createFn(ctx, groupID, accessTokenHash, events)
	}
	return store.CreateGroupResult{}, nil
}

func (s *stubStore) ListEvents(ctx context.Context, groupID string, accessTokenHash []byte, afterSeq int64, limit int, known ...store.KnownPosition) (store.ListEventsResult, error) {
	if s.listFn != nil {
		return s.listFn(ctx, groupID, accessTokenHash, afterSeq, limit, known...)
	}
	return store.ListEventsResult{}, nil
}

func (s *stubStore) AppendEvents(ctx context.Context, groupID string, accessTokenHash []byte, events []store.NewEvent, known ...store.KnownPosition) (store.AppendEventsResult, error) {
	if s.appendFn != nil {
		return s.appendFn(ctx, groupID, accessTokenHash, events, known...)
	}
	return store.AppendEventsResult{}, nil
}

func (s *stubStore) DeleteExpiredGroups(_ context.Context) (int64, error) { return 0, nil }
func (s *stubStore) Ping(ctx context.Context) error {
	if s.pingFn != nil {
		return s.pingFn(ctx)
	}
	return nil
}
func (s *stubStore) Close() error { return nil }

func TestLoggingInfoIsSilentForNormalTrafficAnd404(t *testing.T) {
	t.Parallel()

	logger, buf := newTestLogger(slog.LevelInfo)
	st := openMemoryStore(t)
	h := New(testStaticFS(), st, WithLogger(logger))

	groupID := testGroupID(0x11)
	token := testAccessToken(0x22)

	// Normal GET requests (healthz, meta, SPA, unknown API 404, missing group 404).
	for _, target := range []string{
		"/healthz",
		"/api/v1/meta",
		"/",
		"/api/does-not-exist",
	} {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
	}

	// Missing group -> 404 must stay silent on INFO.
	req404 := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+groupID+"/events", nil)
	req404.Header.Set("Authorization", "Bearer "+token)
	rec404 := httptest.NewRecorder()
	h.ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("missing group status = %d, want 404", rec404.Code)
	}

	// Create group (201), list events (200), append events (200).
	createBody := `{"groupId":"` + groupID + `","events":[{"eventId":"550e8400-e29b-41d4-a716-446655440000","v":1,"iv":"` + testIV(0x01) + `","payload":"` + testPayload(0x02, 24) + `"}]}`
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader(createBody))
	reqCreate.Header.Set("Authorization", "Bearer "+token)
	reqCreate.Header.Set("Content-Type", "application/json")
	recCreate := httptest.NewRecorder()
	h.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusCreated {
		t.Fatalf("create status = %d, want 201", recCreate.Code)
	}

	reqList := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0&limit=50", nil)
	reqList.Header.Set("Authorization", "Bearer "+token)
	recList := httptest.NewRecorder()
	h.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK {
		t.Fatalf("list status = %d, want 200", recList.Code)
	}

	appendBody := `{"events":[{"eventId":"550e8400-e29b-41d4-a716-446655440001","v":1,"iv":"` + testIV(0x03) + `","payload":"` + testPayload(0x04, 24) + `"}]}`
	reqAppend := httptest.NewRequest(http.MethodPost, "/api/v1/groups/"+groupID+"/events", strings.NewReader(appendBody))
	reqAppend.Header.Set("Authorization", "Bearer "+token)
	reqAppend.Header.Set("Content-Type", "application/json")
	recAppend := httptest.NewRecorder()
	h.ServeHTTP(recAppend, reqAppend)
	if recAppend.Code != http.StatusOK {
		t.Fatalf("append status = %d, want 200", recAppend.Code)
	}

	if records := parseLogRecords(t, buf); len(records) != 0 {
		t.Fatalf("expected 0 log records at INFO for normal traffic and 404, got %d: %s", len(records), buf.String())
	}
}

func TestLoggingWarnOnNotableAPIClientErrorsWithoutGroupTag(t *testing.T) {
	t.Parallel()

	// Run at DEBUG level to verify WARN entries still never include the ephemeral group tag.
	logger, buf := newTestLogger(slog.LevelDebug)
	st := openMemoryStore(t)
	h := New(testStaticFS(), st, WithLogger(logger))

	groupID := testGroupID(0x31)
	tokenA := testAccessToken(0x32)
	tokenB := testAccessToken(0x33)

	// Seed a group so we can trigger 409 Conflict with a different token.
	seedBody := `{"groupId":"` + groupID + `","events":[{"eventId":"550e8400-e29b-41d4-a716-446655440010","v":1,"iv":"` + testIV(0x01) + `","payload":"` + testPayload(0x02, 24) + `"}]}`
	reqSeed := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader(seedBody))
	reqSeed.Header.Set("Authorization", "Bearer "+tokenA)
	reqSeed.Header.Set("Content-Type", "application/json")
	h.ServeHTTP(httptest.NewRecorder(), reqSeed)
	buf.Reset()

	// 401 Unauthorized
	req401 := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+groupID+"/events", nil)
	h.ServeHTTP(httptest.NewRecorder(), req401)

	// 415 Unsupported Media Type
	req415 := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader("{}"))
	req415.Header.Set("Authorization", "Bearer "+tokenA)
	req415.Header.Set("Content-Type", "text/plain")
	h.ServeHTTP(httptest.NewRecorder(), req415)

	// 400 Bad Request
	req400 := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=-1", nil)
	req400.Header.Set("Authorization", "Bearer "+tokenA)
	h.ServeHTTP(httptest.NewRecorder(), req400)

	// 409 Conflict
	req409 := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader(seedBody))
	req409.Header.Set("Authorization", "Bearer "+tokenB)
	req409.Header.Set("Content-Type", "application/json")
	h.ServeHTTP(httptest.NewRecorder(), req409)

	// 413 Payload Too Large (> 128 KiB)
	oversized := strings.Repeat("a", maxRequestBodyBytes+100)
	req413 := httptest.NewRequest(http.MethodPost, "/api/v1/groups/"+groupID+"/events", strings.NewReader(`{"events":[{"payload":"`+oversized+`"}]}`))
	req413.Header.Set("Authorization", "Bearer "+tokenA)
	req413.Header.Set("Content-Type", "application/json")
	h.ServeHTTP(httptest.NewRecorder(), req413)

	// 404 Not Found (must NOT produce WARN)
	req404 := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+testGroupID(0x99)+"/events", nil)
	req404.Header.Set("Authorization", "Bearer "+tokenA)
	h.ServeHTTP(httptest.NewRecorder(), req404)

	seenWarnStatuses := make(map[int]bool)
	for _, rec := range parseLogRecords(t, buf) {
		if rec["level"] != "WARN" {
			continue
		}
		if _, hasGroupTag := rec["groupTag"]; hasGroupTag {
			t.Fatalf("WARN log must never include group tag: %v", rec)
		}
		status := int(rec["status"].(float64))
		seenWarnStatuses[status] = true
		if status == http.StatusNotFound {
			t.Fatalf("404 must never produce WARN: %v", rec)
		}
	}

	for _, want := range []int{
		http.StatusUnauthorized,
		http.StatusUnsupportedMediaType,
		http.StatusBadRequest,
		http.StatusConflict,
		http.StatusRequestEntityTooLarge,
	} {
		if !seenWarnStatuses[want] {
			t.Errorf("expected WARN log for status %d, got statuses %v", want, seenWarnStatuses)
		}
	}
}

func TestLoggingWarnOnSlowRequest(t *testing.T) {
	t.Parallel()

	logger, buf := newTestLogger(slog.LevelDebug)
	st := &stubStore{
		listFn: func(_ context.Context, _ string, _ []byte, _ int64, _ int, _ ...store.KnownPosition) (store.ListEventsResult, error) {
			time.Sleep(25 * time.Millisecond)
			return store.ListEventsResult{Events: nil, LastSeq: 0, HasMore: false}, nil
		},
	}

	h := New(testStaticFS(), st, WithLogger(logger), withSlowRequestThreshold(15*time.Millisecond))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+testGroupID(0x41)+"/events", nil)
	req.Header.Set("Authorization", "Bearer "+testAccessToken(0x42))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}

	var foundSlow bool
	for _, r := range parseLogRecords(t, buf) {
		if r["level"] == "WARN" && r["msg"] == "slow http request" {
			foundSlow = true
			if _, hasGroupTag := r["groupTag"]; hasGroupTag {
				t.Fatalf("slow request WARN must not include group tag: %v", r)
			}
			if r["route"] != "GET /api/v1/groups/{groupId}/events" {
				t.Fatalf("route = %v, want pattern", r["route"])
			}
		}
	}
	if !foundSlow {
		t.Fatalf("expected slow http request WARN log, got:\n%s", buf.String())
	}
}

func TestLoggingDebugSyncMetricsEphemeralTagAndUnmatchedRoute(t *testing.T) {
	t.Parallel()

	hexTagRe := regexp.MustCompile(`^[0-9a-f]{8}$`)

	logger1, buf1 := newTestLogger(slog.LevelDebug)
	st1 := openMemoryStore(t)
	h1 := New(testStaticFS(), st1, WithLogger(logger1))

	groupID := testGroupID(0x51)
	token := testAccessToken(0x52)

	// Create group (201)
	createBody := `{"groupId":"` + groupID + `","events":[{"eventId":"550e8400-e29b-41d4-a716-446655440020","v":1,"iv":"` + testIV(0x01) + `","payload":"` + testPayload(0x02, 24) + `"}]}`
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader(createBody))
	reqCreate.Header.Set("Authorization", "Bearer "+token)
	reqCreate.Header.Set("Content-Type", "application/json")
	h1.ServeHTTP(httptest.NewRecorder(), reqCreate)

	// List events (200)
	reqList := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+groupID+"/events?after=0&limit=10", nil)
	reqList.Header.Set("Authorization", "Bearer "+token)
	h1.ServeHTTP(httptest.NewRecorder(), reqList)

	// Append events (200)
	appendBody := `{"events":[{"eventId":"550e8400-e29b-41d4-a716-446655440021","v":1,"iv":"` + testIV(0x03) + `","payload":"` + testPayload(0x04, 24) + `"}]}`
	reqAppend := httptest.NewRequest(http.MethodPost, "/api/v1/groups/"+groupID+"/events", strings.NewReader(appendBody))
	reqAppend.Header.Set("Authorization", "Bearer "+token)
	reqAppend.Header.Set("Content-Type", "application/json")
	h1.ServeHTTP(httptest.NewRecorder(), reqAppend)

	// Unmatched route (empty ServeMux leaves r.Pattern empty -> "<unmatched>")
	reqUnmatched := httptest.NewRequest(http.MethodGet, "/unmatched-secret", nil)
	requestLogging(logger1, 0, http.NewServeMux()).ServeHTTP(httptest.NewRecorder(), reqUnmatched)

	records := parseLogRecords(t, buf1)

	var (
		tagFirst         string
		sawCreated       bool
		sawListed        bool
		sawAppended      bool
		sawUnmatchedLine bool
	)

	for _, rec := range records {
		if rec["level"] != "DEBUG" {
			continue
		}
		if gT, ok := rec["groupTag"].(string); ok {
			if !hexTagRe.MatchString(gT) {
				t.Fatalf("invalid group tag format %q, want 8 lowercase hex chars", gT)
			}
			if tagFirst == "" {
				tagFirst = gT
			} else if gT != tagFirst {
				t.Fatalf("expected stable group tag within process: got %q and %q", tagFirst, gT)
			}
		}

		switch rec["msg"] {
		case "group created":
			sawCreated = true
			if rec["created"] != true || rec["incoming"] != float64(1) || rec["accepted"] != float64(1) || rec["lastSeq"] != float64(1) {
				t.Fatalf("unexpected create sync fields: %v", rec)
			}
		case "group events listed":
			sawListed = true
			if rec["after"] != float64(0) || rec["returned"] != float64(1) || rec["lastSeq"] != float64(1) || rec["hasMore"] != false {
				t.Fatalf("unexpected list sync fields: %v", rec)
			}
		case "group events appended":
			sawAppended = true
			if rec["incoming"] != float64(1) || rec["accepted"] != float64(1) || rec["lastSeq"] != float64(2) {
				t.Fatalf("unexpected append sync fields: %v", rec)
			}
		case "http request":
			if rec["route"] == unmatchedRoutePattern && rec["method"] == http.MethodGet {
				sawUnmatchedLine = true
			}
		}
	}

	if strings.Contains(buf1.String(), "unmatched-secret") {
		t.Fatalf("unmatched raw path segment leaked into DEBUG logs:\n%s", buf1.String())
	}

	if tagFirst == "" || !sawCreated || !sawListed || !sawAppended || !sawUnmatchedLine {
		t.Fatalf("missing expected DEBUG logs (tag=%q created=%v listed=%v appended=%v unmatched=%v)\n%s",
			tagFirst, sawCreated, sawListed, sawAppended, sawUnmatchedLine, buf1.String())
	}

	// Second server instance must generate a fresh ephemeral HMAC key (rotating the tag).
	logger2, buf2 := newTestLogger(slog.LevelDebug)
	h2 := New(testStaticFS(), openMemoryStore(t), WithLogger(logger2))
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+groupID+"/events", nil)
	req2.Header.Set("Authorization", "Bearer "+token)
	h2.ServeHTTP(httptest.NewRecorder(), req2)

	var tagSecond string
	for _, rec := range parseLogRecords(t, buf2) {
		if gT, ok := rec["groupTag"].(string); ok {
			tagSecond = gT
			break
		}
	}
	if tagSecond == "" {
		t.Fatalf("expected group tag in second server instance logs:\n%s", buf2.String())
	}
	if tagSecond == tagFirst {
		t.Fatalf("expected ephemeral HMAC key rotation across server instances, both produced %q", tagFirst)
	}
}

func TestLoggingPrivacyExclusionList(t *testing.T) {
	t.Parallel()

	logger, buf := newTestLogger(slog.LevelDebug)
	st := openMemoryStore(t)

	announcementSecret := "Maintenance window secret banner text"
	h := New(testStaticFS(), st, WithLogger(logger), WithAnnouncement(announcementSecret))

	groupID := testGroupID(0x61)
	token := testAccessToken(0x62)
	eventID := "550e8400-e29b-41d4-a716-446655440099"
	iv := testIV(0x63)
	payload := testPayload(0x64, 32)
	unmatchedSecretSegment := "top-secret-path-segment"

	body := `{"groupId":"` + groupID + `","events":[{"eventId":"` + eventID + `","v":1,"iv":"` + iv + `","payload":"` + payload + `"}]}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/groups", strings.NewReader(body))
	req.RemoteAddr = "203.0.113.55:43210"
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", "198.51.100.12")
	req.Header.Set("X-Real-IP", "198.51.100.13")
	req.Header.Set("User-Agent", "SensitiveClientAgent/9.9")
	req.Header.Set("Referer", "https://private.example.org/ref")
	req.Header.Set("Origin", "https://private.example.org")
	h.ServeHTTP(httptest.NewRecorder(), req)

	reqMeta := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
	h.ServeHTTP(httptest.NewRecorder(), reqMeta)

	reqBadPath := httptest.NewRequest(http.MethodGet, "/api/"+unmatchedSecretSegment, nil)
	h.ServeHTTP(httptest.NewRecorder(), reqBadPath)

	logged := buf.String()
	forbidden := []string{
		groupID,
		token,
		eventID,
		iv,
		payload,
		announcementSecret,
		unmatchedSecretSegment,
		"203.0.113.55",
		"198.51.100.12",
		"198.51.100.13",
		"SensitiveClientAgent",
		"private.example.org",
	}

	for _, secret := range forbidden {
		if strings.Contains(logged, secret) {
			t.Errorf("log output leaked forbidden value %q:\n%s", secret, logged)
		}
	}
}

func TestLoggingPanicRecovery(t *testing.T) {
	t.Parallel()

	logger, buf := newTestLogger(slog.LevelDebug)
	st := &stubStore{
		listFn: func(_ context.Context, _ string, _ []byte, _ int64, _ int, _ ...store.KnownPosition) (store.ListEventsResult, error) {
			panic("simulated nil deref")
		},
	}

	h := New(testStaticFS(), st, WithLogger(logger))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+testGroupID(0x71)+"/events", nil)
	req.Header.Set("Authorization", "Bearer "+testAccessToken(0x72))
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing security headers on panic recovery response")
	}

	var env errorEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("panic recovery response is not valid JSON: %v", err)
	}
	if env.Error.Code != "internal_error" {
		t.Fatalf("error code = %q, want internal_error", env.Error.Code)
	}

	var sawError bool
	for _, r := range parseLogRecords(t, buf) {
		if r["level"] == "ERROR" && r["msg"] == "http handler panic recovered" {
			sawError = true
			if _, hasGroupTag := r["groupTag"]; hasGroupTag {
				t.Fatalf("ERROR panic log must not include group tag: %v", r)
			}
			if r["route"] != "GET /api/v1/groups/{groupId}/events" {
				t.Fatalf("route = %v, want matched pattern", r["route"])
			}
		}
	}
	if !sawError {
		t.Fatalf("expected ERROR panic log entry, got:\n%s", buf.String())
	}
}

func TestLoggingHealthzFailureAndStore5xxLogError(t *testing.T) {
	t.Parallel()

	logger, buf := newTestLogger(slog.LevelDebug)
	st := &stubStore{
		pingFn: func(_ context.Context) error {
			return errors.New("database is locked")
		},
		listFn: func(_ context.Context, _ string, _ []byte, _ int64, _ int, _ ...store.KnownPosition) (store.ListEventsResult, error) {
			return store.ListEventsResult{}, errors.New("disk I/O error")
		},
	}

	h := New(testStaticFS(), st, WithLogger(logger))

	// /healthz failure -> 503 + ERROR
	recHealth := httptest.NewRecorder()
	h.ServeHTTP(recHealth, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if recHealth.Code != http.StatusServiceUnavailable {
		t.Fatalf("/healthz status = %d, want 503", recHealth.Code)
	}

	// Store 5xx failure -> 500 + ERROR without group tag
	reqList := httptest.NewRequest(http.MethodGet, "/api/v1/groups/"+testGroupID(0x81)+"/events", nil)
	reqList.Header.Set("Authorization", "Bearer "+testAccessToken(0x82))
	recList := httptest.NewRecorder()
	h.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusInternalServerError {
		t.Fatalf("list status = %d, want 500", recList.Code)
	}

	var sawHealthErr, sawListErr bool
	for _, r := range parseLogRecords(t, buf) {
		if r["level"] != "ERROR" {
			continue
		}
		if _, hasGroupTag := r["groupTag"]; hasGroupTag {
			t.Fatalf("ERROR log must not include group tag: %v", r)
		}
		switch r["msg"] {
		case "healthcheck failed":
			sawHealthErr = true
		case "failed to list events":
			sawListErr = true
		}
	}

	if !sawHealthErr || !sawListErr {
		t.Fatalf("expected both healthcheck and store ERROR logs (health=%v list=%v):\n%s",
			sawHealthErr, sawListErr, buf.String())
	}
}
