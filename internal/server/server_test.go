package server_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/thurse93/fsplit/internal/server"
	"github.com/thurse93/fsplit/internal/store"
)

// discardLogger suppresses expected WARN/ERROR logs in negative test cases.
func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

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
	h := server.New(
		testStaticFS(),
		&stubStore{pingErr: errors.New("db down")},
		server.WithLogger(discardLogger()),
	)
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

func TestStaticPWAHeaders(t *testing.T) {
	t.Parallel()

	staticFS := fstest.MapFS{
		"index.html":               {Data: []byte("<!doctype html><html><body>fsplit</body></html>")},
		"sw.js":                    {Data: []byte("self.addEventListener('fetch', () => {});")},
		"manifest.webmanifest":     {Data: []byte(`{"name":"fsplit","display":"standalone"}`)},
		"workbox-9c191d2f.js":      {Data: []byte("// workbox")},
		"assets/index-abc12345.js": {Data: []byte("console.log('ok');")},
		"pwa-192x192.png":          {Data: []byte("png")},
	}

	handler := server.New(staticFS, nil)

	tests := []struct {
		name             string
		path             string
		wantCacheControl string
	}{
		{
			name:             "index root uses no-cache",
			path:             "/",
			wantCacheControl: "no-cache",
		},
		{
			name:             "service worker uses no-cache",
			path:             "/sw.js",
			wantCacheControl: "no-cache",
		},
		{
			name:             "web manifest uses no-cache",
			path:             "/manifest.webmanifest",
			wantCacheControl: "no-cache",
		},
		{
			name:             "hashed bundle asset is immutable",
			path:             "/assets/index-abc12345.js",
			wantCacheControl: "public, max-age=31536000, immutable",
		},
		{
			name:             "hashed workbox runtime is immutable",
			path:             "/workbox-9c191d2f.js",
			wantCacheControl: "public, max-age=31536000, immutable",
		},
		{
			name:             "root icon gets moderate cache lifetime",
			path:             "/pwa-192x192.png",
			wantCacheControl: "public, max-age=86400",
		},
		{
			name:             "meta endpoint stays no-store",
			path:             "/api/v1/meta",
			wantCacheControl: "no-store",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("GET %s: status = %d, want %d", tc.path, rec.Code, http.StatusOK)
			}
			if got := rec.Header().Get("Cache-Control"); got != tc.wantCacheControl {
				t.Fatalf("GET %s: Cache-Control = %q, want %q", tc.path, got, tc.wantCacheControl)
			}

			csp := rec.Header().Get("Content-Security-Policy")
			if !strings.Contains(csp, "manifest-src 'self'") || !strings.Contains(csp, "worker-src 'self'") {
				t.Fatalf("GET %s: CSP missing PWA directives: %q", tc.path, csp)
			}
		})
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
