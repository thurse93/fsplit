package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/thurse93/fsplit/internal/store"
)

type spyCleanupStore struct {
	store.Store
	calls   atomic.Int32
	deleted int64
	err     error
	onCall  func()
}

func (s *spyCleanupStore) DeleteExpiredGroups(_ context.Context) (int64, error) {
	s.calls.Add(1)
	if s.onCall != nil {
		s.onCall()
	}
	return s.deleted, s.err
}

type syncLogBuffer struct {
	mu      sync.Mutex
	buf     bytes.Buffer
	written chan struct{}
}

func newSyncLogBuffer() *syncLogBuffer {
	return &syncLogBuffer{
		written: make(chan struct{}, 8),
	}
}

func (b *syncLogBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	n, err := b.buf.Write(p)
	b.mu.Unlock()

	select {
	case b.written <- struct{}{}:
	default:
	}
	return n, err
}

func (b *syncLogBuffer) parseRecords(t *testing.T) []map[string]any {
	t.Helper()

	b.mu.Lock()
	raw := strings.TrimSpace(b.buf.String())
	b.mu.Unlock()

	if raw == "" {
		return nil
	}

	lines := strings.Split(raw, "\n")
	records := make([]map[string]any, 0, len(lines))
	for _, line := range lines {
		var rec map[string]any
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("failed to parse JSON log line %q: %v", line, err)
		}
		records = append(records, rec)
	}
	return records
}

func TestRunCleanupWorkerRunsImmediatelyAndPeriodically(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	spy := &spyCleanupStore{}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	done := make(chan struct{})
	go func() {
		defer close(done)
		store.RunCleanupWorker(ctx, spy, 10*time.Millisecond, logger)
	}()

	deadline := time.Now().Add(time.Second)
	for spy.calls.Load() < 3 {
		if time.Now().After(deadline) {
			t.Fatalf("cleanup calls = %d, want at least 3 (startup + periodic ticks)", spy.calls.Load())
		}
		time.Sleep(5 * time.Millisecond)
	}

	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("RunCleanupWorker did not stop after context cancellation")
	}
}

func TestRunCleanupWorkerLogging(t *testing.T) {
	t.Parallel()

	t.Run("info stays silent when deleted is zero", func(t *testing.T) {
		t.Parallel()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		called := make(chan struct{}, 1)
		spy := &spyCleanupStore{
			deleted: 0,
			onCall: func() {
				select {
				case called <- struct{}{}:
				default:
				}
			},
		}

		buf := newSyncLogBuffer()
		logger := slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{Level: slog.LevelInfo}))

		done := make(chan struct{})
		go func() {
			defer close(done)
			store.RunCleanupWorker(ctx, spy, time.Hour, logger)
		}()

		<-called
		cancel()
		<-done

		if records := buf.parseRecords(t); len(records) != 0 {
			t.Fatalf("expected 0 log records at INFO when deleted=0, got %v", records)
		}
	})

	t.Run("info logs deleted count and durationMs when deleted is positive", func(t *testing.T) {
		t.Parallel()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		spy := &spyCleanupStore{deleted: 3}
		buf := newSyncLogBuffer()
		logger := slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{Level: slog.LevelInfo}))

		done := make(chan struct{})
		go func() {
			defer close(done)
			store.RunCleanupWorker(ctx, spy, time.Hour, logger)
		}()

		select {
		case <-buf.written:
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for cleanup INFO log")
		}

		cancel()
		<-done

		records := buf.parseRecords(t)
		if len(records) != 1 {
			t.Fatalf("expected 1 log record, got %d: %v", len(records), records)
		}
		rec := records[0]
		if rec["level"] != "INFO" || rec["msg"] != "cleaned up expired groups" {
			t.Fatalf("unexpected log record: %v", rec)
		}
		if rec["deleted"] != float64(3) {
			t.Fatalf("deleted = %v, want 3", rec["deleted"])
		}
		if _, ok := rec["durationMs"].(float64); !ok {
			t.Fatalf("missing numeric durationMs in record: %v", rec)
		}
	})

	t.Run("debug logs zero-deletion pass with durationMs", func(t *testing.T) {
		t.Parallel()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		spy := &spyCleanupStore{deleted: 0}
		buf := newSyncLogBuffer()
		logger := slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{Level: slog.LevelDebug}))

		done := make(chan struct{})
		go func() {
			defer close(done)
			store.RunCleanupWorker(ctx, spy, time.Hour, logger)
		}()

		select {
		case <-buf.written:
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for cleanup DEBUG log")
		}

		cancel()
		<-done

		records := buf.parseRecords(t)
		if len(records) != 1 {
			t.Fatalf("expected 1 log record, got %d: %v", len(records), records)
		}
		rec := records[0]
		if rec["level"] != "DEBUG" || rec["msg"] != "cleaned up expired groups" {
			t.Fatalf("unexpected log record: %v", rec)
		}
		if rec["deleted"] != float64(0) {
			t.Fatalf("deleted = %v, want 0", rec["deleted"])
		}
		if _, ok := rec["durationMs"].(float64); !ok {
			t.Fatalf("missing numeric durationMs in record: %v", rec)
		}
	})

	t.Run("error logs store failure with durationMs", func(t *testing.T) {
		t.Parallel()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		spy := &spyCleanupStore{err: errors.New("sqlite busy")}
		buf := newSyncLogBuffer()
		logger := slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{Level: slog.LevelInfo}))

		done := make(chan struct{})
		go func() {
			defer close(done)
			store.RunCleanupWorker(ctx, spy, time.Hour, logger)
		}()

		select {
		case <-buf.written:
		case <-time.After(time.Second):
			t.Fatal("timed out waiting for cleanup ERROR log")
		}

		cancel()
		<-done

		records := buf.parseRecords(t)
		if len(records) != 1 {
			t.Fatalf("expected 1 log record, got %d: %v", len(records), records)
		}
		rec := records[0]
		if rec["level"] != "ERROR" || rec["msg"] != "failed to clean up expired groups" {
			t.Fatalf("unexpected log record: %v", rec)
		}
		if rec["error"] != "sqlite busy" {
			t.Fatalf("error = %v, want %q", rec["error"], "sqlite busy")
		}
		if _, ok := rec["durationMs"].(float64); !ok {
			t.Fatalf("missing numeric durationMs in record: %v", rec)
		}
	})

	t.Run("canceled context suppresses error log", func(t *testing.T) {
		t.Parallel()

		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		spy := &spyCleanupStore{err: context.Canceled}
		buf := newSyncLogBuffer()
		logger := slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{Level: slog.LevelDebug}))

		store.RunCleanupWorker(ctx, spy, time.Hour, logger)

		if records := buf.parseRecords(t); len(records) != 0 {
			t.Fatalf("expected 0 log records when context is already canceled, got %v", records)
		}
	})
}
