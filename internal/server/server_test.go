package server_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/thurse93/fsplit/internal/server"
	"github.com/thurse93/fsplit/internal/store"
)

type stubStore struct {
	store.Store
	pingErr error
}

func (s *stubStore) Ping(_ context.Context) error {
	return s.pingErr
}

func testStaticFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":    &fstest.MapFile{Data: []byte("<!doctype html><html><body>fsplit</body></html>")},
		"assets/app.js": &fstest.MapFile{Data: []byte("console.log('ok');")},
	}
}

func TestHealthz(t *testing.T) {
	h := server.New(testStaticFS(), &stubStore{})
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q, want application/json", ct)
	}
	if cors := rec.Header().Get("Access-Control-Allow-Origin"); cors != "" {
		t.Fatalf("unexpected CORS header: %q", cors)
	}

	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if body["status"] != "ok" {
		t.Fatalf("status field = %q, want ok", body["status"])
	}
}

func TestHealthzUnavailable(t *testing.T) {
	h := server.New(testStaticFS(), &stubStore{pingErr: errors.New("db down")})
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusServiceUnavailable)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q, want application/json", ct)
	}
}

func TestSecurityHeadersAndSPA(t *testing.T) {
	h := server.New(testStaticFS(), &stubStore{})
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if !strings.Contains(rec.Body.String(), "fsplit") {
		t.Fatalf("body missing index content: %q", rec.Body.String())
	}

	csp := rec.Header().Get("Content-Security-Policy")
	for _, directive := range []string{"connect-src 'self'", "frame-ancestors 'none'"} {
		if !strings.Contains(csp, directive) {
			t.Errorf("CSP %q missing directive %q", csp, directive)
		}
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Errorf("Referrer-Policy = %q, want no-referrer", got)
	}
}

func TestRoutingBoundaries(t *testing.T) {
	h := server.New(testStaticFS(), &stubStore{})

	tests := []struct {
		name       string
		path       string
		wantStatus int
		wantCT     string
	}{
		{name: "existing asset", path: "/assets/app.js", wantStatus: http.StatusOK, wantCT: "text/javascript"},
		{name: "missing asset", path: "/assets/missing.js", wantStatus: http.StatusNotFound, wantCT: "text/plain"},
		{name: "spa fallback", path: "/groups/demo", wantStatus: http.StatusOK, wantCT: "text/html"},
		{name: "unknown api route", path: "/api/v1/unknown", wantStatus: http.StatusNotFound, wantCT: "application/json"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tc.wantStatus)
			}
			if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, tc.wantCT) {
				t.Fatalf("Content-Type = %q, want prefix %q", ct, tc.wantCT)
			}
		})
	}
}
