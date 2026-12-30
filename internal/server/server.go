package server

import (
	"encoding/json"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/thurse93/fsplit/internal/config"
	"github.com/thurse93/fsplit/internal/store"
)

const contentSecurityPolicy = "" +
	"default-src 'self'; " +
	"script-src 'self'; " +
	"style-src 'self'; " +
	"img-src 'self' data:; " +
	"font-src 'self'; " +
	"connect-src 'self'; " +
	"manifest-src 'self'; " +
	"worker-src 'self'; " +
	"base-uri 'self'; " +
	"form-action 'self'; " +
	"frame-ancestors 'none'; " +
	"object-src 'none'"

// Option configures optional server behavior.
type Option func(*options)

type options struct {
	announcement         string
	popularCurrencies    []string
	privacyURL           string
	imprintURL           string
	groupTTLDays         int
	groupMaxEvents       int
	logger               *slog.Logger
	slowRequestThreshold time.Duration
}

// WithAnnouncement configures the optional operator announcement exposed via GET /api/v1/meta.
func WithAnnouncement(text string) Option {
	return func(o *options) {
		o.announcement = text
	}
}

// WithPopularCurrencies configures the prioritized ISO-4217 currency list exposed via GET /api/v1/meta.
func WithPopularCurrencies(codes []string) Option {
	return func(o *options) {
		o.popularCurrencies = slices.Clone(codes)
	}
}

// WithPrivacyURL configures the optional operator privacy policy URL exposed via GET /api/v1/meta.
func WithPrivacyURL(rawURL string) Option {
	return func(o *options) {
		o.privacyURL = rawURL
	}
}

// WithImprintURL configures the optional operator imprint URL exposed via GET /api/v1/meta.
func WithImprintURL(rawURL string) Option {
	return func(o *options) {
		o.imprintURL = rawURL
	}
}

// WithGroupTTLDays configures the inactivity TTL (in days; 0 = disabled) exposed via GET /api/v1/meta.
func WithGroupTTLDays(days int) Option {
	return func(o *options) {
		o.groupTTLDays = days
	}
}

// WithGroupMaxEvents configures the per-group event limit (0 = unlimited) exposed via GET /api/v1/meta.
func WithGroupMaxEvents(maxEvents int) Option {
	return func(o *options) {
		o.groupMaxEvents = maxEvents
	}
}

// WithLogger configures the structured logger used by HTTP middleware and handlers.
func WithLogger(logger *slog.Logger) Option {
	return func(o *options) {
		o.logger = logger
	}
}

func withSlowRequestThreshold(d time.Duration) Option {
	return func(o *options) {
		o.slowRequestThreshold = d
	}
}

type errorEnvelope struct {
	Error errorBody `json:"error"`
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// New constructs the HTTP handler with API routes, healthcheck, security headers, logging, recovery, and embedded SPA serving.
func New(staticFS fs.FS, st store.Store, opts ...Option) http.Handler {
	cfg := options{
		groupTTLDays:   config.DefaultGroupTTLDays,
		groupMaxEvents: config.DefaultGroupMaxEvents,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}

	logger := cfg.logger
	if logger == nil {
		logger = slog.Default()
	}

	tagger := newGroupTagger()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz(st, logger))
	mux.HandleFunc("GET /api/v1/meta", handleMeta(
		cfg.announcement,
		cfg.popularCurrencies,
		cfg.privacyURL,
		cfg.imprintURL,
		cfg.groupTTLDays,
		cfg.groupMaxEvents,
	))
	mux.HandleFunc("POST /api/v1/groups", handleCreateGroup(st, logger, tagger))
	mux.HandleFunc("GET /api/v1/groups/{groupId}/events", handleListEvents(st, logger, tagger))
	mux.HandleFunc("POST /api/v1/groups/{groupId}/events", handleAppendEvents(st, logger, tagger))
	mux.HandleFunc("/api/", handleAPINotFound(logger))
	mux.Handle("/", newSPAHandler(staticFS))

	return securityHeaders(requestLogging(logger, cfg.slowRequestThreshold, panicRecovery(logger, mux)))
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	writeJSONWithLogger(slog.Default(), w, status, payload)
}

func writeJSONWithLogger(logger *slog.Logger, w http.ResponseWriter, status int, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		logger.Error("failed to marshal json response", "error", err)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"code":"internal_error","message":"Internal server error."}}` + "\n"))
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(append(data, '\n'))
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeErrorWithLogger(slog.Default(), w, status, code, message)
}

func writeErrorWithLogger(logger *slog.Logger, w http.ResponseWriter, status int, code, message string) {
	writeJSONWithLogger(logger, w, status, errorEnvelope{
		Error: errorBody{
			Code:    code,
			Message: message,
		},
	})
}

func handleHealthz(st store.Store, logger *slog.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if st == nil {
			logger.Error("healthcheck failed", "reason", "storage_unavailable")
			writeErrorWithLogger(logger, w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}
		if err := st.Ping(r.Context()); err != nil {
			logger.Error("healthcheck failed", "error", err)
			writeErrorWithLogger(logger, w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		writeJSONWithLogger(logger, w, http.StatusOK, map[string]string{"status": "ok"})
	}
}

func handleAPINotFound(logger *slog.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		setRequestRejectReason(r, "api_route_not_found")
		writeErrorWithLogger(logger, w, http.StatusNotFound, "not_found", "Not found.")
	}
}

func newSPAHandler(staticFS fs.FS) http.Handler {
	fileServer := http.FileServerFS(staticFS)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
			return
		}

		cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if cleanPath == "" || cleanPath == "index.html" {
			serveIndexHTML(w, r, staticFS)
			return
		}

		if info, err := fs.Stat(staticFS, cleanPath); err == nil && !info.IsDir() {
			if cacheControl := staticCacheControl(cleanPath); cacheControl != "" {
				w.Header().Set("Cache-Control", cacheControl)
			}
			fileServer.ServeHTTP(w, r)
			return
		}

		// Do not silently fall back to index.html for missing asset files (paths with an extension).
		if path.Ext(cleanPath) != "" {
			http.NotFound(w, r)
			return
		}

		serveIndexHTML(w, r, staticFS)
	})
}

func staticCacheControl(cleanPath string) string {
	switch {
	case cleanPath == "sw.js", cleanPath == "manifest.webmanifest":
		return "no-cache"
	case strings.HasPrefix(cleanPath, "assets/"):
		return "public, max-age=31536000, immutable"
	case strings.HasPrefix(cleanPath, "workbox-") && strings.HasSuffix(cleanPath, ".js"):
		return "public, max-age=31536000, immutable"
	default:
		return "public, max-age=86400"
	}
}

func serveIndexHTML(w http.ResponseWriter, r *http.Request, staticFS fs.FS) {
	data, err := fs.ReadFile(staticFS, "index.html")
	if err != nil {
		http.Error(w, "frontend assets not built", http.StatusServiceUnavailable)
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(data)
}
