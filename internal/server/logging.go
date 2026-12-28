package server

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

const (
	defaultSlowRequestThreshold = time.Second
	unmatchedRoutePattern       = "<unmatched>"
	ephemeralHMACKeyBytes       = 32
	groupTagBytes               = 4 // 4 bytes = 8 lowercase hex characters (32 bits)
)

// groupTagger computes ephemeral, per-process correlation tags for group IDs on DEBUG level.
type groupTagger struct {
	key []byte
}

func newGroupTagger() *groupTagger {
	key := make([]byte, ephemeralHMACKeyBytes)
	if _, err := rand.Read(key); err != nil {
		panic("fsplit: failed to generate ephemeral log HMAC key: " + err.Error())
	}
	return &groupTagger{key: key}
}

func (t *groupTagger) tag(groupID string) string {
	if t == nil || len(t.key) == 0 || groupID == "" {
		return ""
	}
	mac := hmac.New(sha256.New, t.key)
	_, _ = mac.Write([]byte(groupID))
	sum := mac.Sum(nil)
	return hex.EncodeToString(sum[:groupTagBytes])
}

type requestLogStateKey struct{}

// requestLogState carries safe, DEBUG-only correlation metadata from handlers back to middleware.
type requestLogState struct {
	groupTag string
	reason   string
}

func withRequestLogState(ctx context.Context, state *requestLogState) context.Context {
	return context.WithValue(ctx, requestLogStateKey{}, state)
}

func requestLogStateFromContext(ctx context.Context) *requestLogState {
	state, _ := ctx.Value(requestLogStateKey{}).(*requestLogState)
	return state
}

func setRequestGroupTag(r *http.Request, tag string) {
	if tag == "" {
		return
	}
	if state := requestLogStateFromContext(r.Context()); state != nil {
		state.groupTag = tag
	}
}

func setRequestRejectReason(r *http.Request, reason string) {
	if reason == "" {
		return
	}
	if state := requestLogStateFromContext(r.Context()); state != nil {
		state.reason = reason
	}
}

type statusResponseWriter struct {
	http.ResponseWriter
	status      int
	bytes       int64
	wroteHeader bool
}

func (w *statusResponseWriter) WriteHeader(status int) {
	if w.wroteHeader {
		return
	}
	w.status = status
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *statusResponseWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(p)
	w.bytes += int64(n)
	return n, err
}

func (w *statusResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func routePattern(r *http.Request) string {
	if r == nil || r.Pattern == "" {
		return unmatchedRoutePattern
	}
	return r.Pattern
}

func isAPIPattern(pattern string) bool {
	return strings.HasPrefix(pattern, "/api/") || strings.Contains(pattern, " /api/")
}

func isNotableAPIClientError(pattern string, status int) bool {
	if !isAPIPattern(pattern) {
		return false
	}
	switch status {
	case http.StatusBadRequest,
		http.StatusUnauthorized,
		http.StatusConflict,
		http.StatusRequestEntityTooLarge,
		http.StatusUnsupportedMediaType:
		return true
	default:
		return false
	}
}

func requestLogging(logger *slog.Logger, slowThreshold time.Duration, next http.Handler) http.Handler {
	if slowThreshold <= 0 {
		slowThreshold = defaultSlowRequestThreshold
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		state := &requestLogState{}
		r = r.WithContext(withRequestLogState(r.Context(), state))
		rw := &statusResponseWriter{ResponseWriter: w}

		next.ServeHTTP(rw, r)

		duration := time.Since(start)
		durationMs := duration.Milliseconds()
		status := rw.status
		if !rw.wroteHeader {
			status = http.StatusOK
		}
		route := routePattern(r)

		// Never include the ephemeral group tag on WARN logs (DEBUG-only per docs/protocol.md).
		if isNotableAPIClientError(route, status) {
			logger.Warn("api client error",
				"method", r.Method,
				"route", route,
				"status", status,
				"durationMs", durationMs,
			)
		}

		if duration >= slowThreshold {
			logger.Warn("slow http request",
				"method", r.Method,
				"route", route,
				"status", status,
				"durationMs", durationMs,
			)
		}

		if logger.Enabled(r.Context(), slog.LevelDebug) {
			attrs := make([]any, 0, 14)
			attrs = append(attrs,
				"method", r.Method,
				"route", route,
				"status", status,
				"bytes", rw.bytes,
				"durationMs", durationMs,
			)
			if state.groupTag != "" {
				attrs = append(attrs, "groupTag", state.groupTag)
			}
			if state.reason != "" {
				attrs = append(attrs, "reason", state.reason)
			}
			logger.Debug("http request", attrs...)
		}
	})
}

func panicRecovery(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				// Preserve net/http's intentional abort sentinel.
				if rec == http.ErrAbortHandler {
					panic(rec)
				}

				logger.Error("http handler panic recovered",
					"method", r.Method,
					"route", routePattern(r),
					"panic", fmt.Sprint(rec),
				)

				if rw, ok := w.(*statusResponseWriter); !ok || !rw.wroteHeader {
					writeErrorWithLogger(logger, w, http.StatusInternalServerError, "internal_error", "Internal server error.")
				}
			}
		}()

		next.ServeHTTP(w, r)
	})
}
