package store_test

import (
	"context"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"

	"github.com/thurse93/fsplit/internal/store"
)

type spyCleanupStore struct {
	store.Store
	calls atomic.Int32
}

func (s *spyCleanupStore) DeleteExpiredGroups(_ context.Context) (int64, error) {
	s.calls.Add(1)
	return 0, nil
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
