package store

import (
	"context"
	"log/slog"
	"time"
)

// DefaultCleanupInterval is the periodic interval for purging expired groups.
const DefaultCleanupInterval = time.Hour

// RunCleanupWorker deletes expired groups immediately on start and then periodically
// at the given interval until ctx is canceled.
func RunCleanupWorker(ctx context.Context, st Store, interval time.Duration, logger *slog.Logger) {
	if interval <= 0 {
		interval = DefaultCleanupInterval
	}
	if logger == nil {
		logger = slog.Default()
	}

	runOnce := func() {
		start := time.Now()
		deleted, err := st.DeleteExpiredGroups(ctx)
		durationMs := time.Since(start).Milliseconds()
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			logger.Error("failed to clean up expired groups",
				"error", err,
				"durationMs", durationMs,
			)
			return
		}
		if deleted > 0 {
			logger.Info("cleaned up expired groups",
				"deleted", deleted,
				"durationMs", durationMs,
			)
			return
		}
		logger.Debug("cleaned up expired groups",
			"deleted", deleted,
			"durationMs", durationMs,
		)
	}

	// Execute one cleanup pass immediately at startup.
	runOnce()

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			runOnce()
		}
	}
}
