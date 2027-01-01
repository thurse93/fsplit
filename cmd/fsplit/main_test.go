package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/thurse93/fsplit/internal/config"
	"github.com/thurse93/fsplit/internal/store"
)

func TestOpenStorePassesGroupMaxEvents(t *testing.T) {
	ctx := context.Background()
	st, err := openStore(ctx, config.Config{
		DBBackend:      config.DBBackendSQLite,
		SQLitePath:     ":memory:",
		GroupTTL:       time.Hour,
		GroupMaxEvents: 2,
	})
	if err != nil {
		t.Fatalf("openStore() error = %v", err)
	}
	t.Cleanup(func() {
		if err := st.Close(); err != nil {
			t.Errorf("Close() error = %v", err)
		}
	})

	tokenSum := sha256.Sum256([]byte("main-test-token"))
	tokenHash := tokenSum[:]

	if _, err := st.CreateGroup(ctx, "grp-limit", tokenHash, []store.NewEvent{
		{EventID: "e1", ProtocolVersion: 1, IV: []byte("iv1"), Payload: []byte("p1")},
		{EventID: "e2", ProtocolVersion: 1, IV: []byte("iv2"), Payload: []byte("p2")},
	}); err != nil {
		t.Fatalf("CreateGroup() error = %v", err)
	}

	listed, err := st.ListEvents(ctx, "grp-limit", tokenHash, 0, 10, store.KnownPosition{})
	if err != nil {
		t.Fatalf("ListEvents() error = %v", err)
	}
	if !listed.LimitReached || listed.LastSeq != 2 {
		t.Fatalf("ListEvents() = %+v, want LimitReached=true LastSeq=2", listed)
	}

	if _, err := st.AppendEvents(ctx, "grp-limit", tokenHash, []store.NewEvent{
		{EventID: "e3", ProtocolVersion: 1, IV: []byte("iv3"), Payload: []byte("p3")},
	}, store.KnownPosition{}); !errors.Is(err, store.ErrGroupEventLimitReached) {
		t.Fatalf("AppendEvents(over limit) err = %v, want ErrGroupEventLimitReached", err)
	}
}

func TestResolveHealthcheckURL(t *testing.T) {
	tests := []struct {
		name    string
		env     map[string]string
		want    string
		wantErr bool
	}{
		{
			name: "unset uses default listen address",
			env:  map[string]string{},
			want: "http://127.0.0.1:8080/healthz",
		},
		{
			name: "whitespace uses default listen address",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": "   "},
			want: "http://127.0.0.1:8080/healthz",
		},
		{
			name: "port only maps to ipv4 loopback",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": ":9090"},
			want: "http://127.0.0.1:9090/healthz",
		},
		{
			name: "ipv4 wildcard maps to ipv4 loopback",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": "0.0.0.0:8081"},
			want: "http://127.0.0.1:8081/healthz",
		},
		{
			name: "ipv6 wildcard maps to ipv6 loopback",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": "[::]:8082"},
			want: "http://[::1]:8082/healthz",
		},
		{
			name: "explicit ipv4 loopback preserved",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": "127.0.0.1:8083"},
			want: "http://127.0.0.1:8083/healthz",
		},
		{
			name: "explicit ipv6 loopback preserved",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": "[::1]:8084"},
			want: "http://[::1]:8084/healthz",
		},
		{
			name: "explicit hostname preserved",
			env:  map[string]string{"FSPLIT_LISTEN_ADDR": "localhost:8085"},
			want: "http://localhost:8085/healthz",
		},
		{
			name:    "missing colon fails",
			env:     map[string]string{"FSPLIT_LISTEN_ADDR": "8080"},
			wantErr: true,
		},
		{
			name:    "empty port fails",
			env:     map[string]string{"FSPLIT_LISTEN_ADDR": "127.0.0.1:"},
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			lookup := func(key string) (string, bool) {
				v, ok := tc.env[key]
				return v, ok
			}

			got, err := resolveHealthcheckURL(lookup)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got url %q", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRunHealthcheck(t *testing.T) {
	t.Run("healthy 200 ok", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/healthz" {
				t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		}))
		defer srv.Close()

		if err := runHealthcheck(context.Background(), srv.URL+"/healthz", nil); err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
	})

	t.Run("unhealthy 503 fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
		}))
		defer srv.Close()

		if err := runHealthcheck(context.Background(), srv.URL+"/healthz", nil); err == nil {
			t.Fatal("expected error for 503 response, got nil")
		}
	})

	t.Run("redirect is not treated as healthy", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/healthz" {
				http.Redirect(w, r, "/ok", http.StatusFound)
				return
			}
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		if err := runHealthcheck(context.Background(), srv.URL+"/healthz", nil); err == nil {
			t.Fatal("expected error for redirect response, got nil")
		}
	})

	t.Run("unreachable server fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
		closedURL := srv.URL + "/healthz"
		srv.Close()

		if err := runHealthcheck(context.Background(), closedURL, nil); err == nil {
			t.Fatal("expected error for unreachable server, got nil")
		}
	})
}
