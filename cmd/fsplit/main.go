package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/thurse93/fsplit/internal/server"
	"github.com/thurse93/fsplit/internal/store"
	"github.com/thurse93/fsplit/web"
)

const defaultGroupTTL = 365 * 24 * time.Hour

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))

	addr := os.Getenv("FSPLIT_LISTEN_ADDR")
	if addr == "" {
		addr = ":8080"
	}

	dbPath := os.Getenv("FSPLIT_DB_PATH")
	if dbPath == "" {
		dbPath = "./data/fsplit.db"
	}

	distFS, err := web.DistFS()
	if err != nil {
		logger.Error("failed to initialize embedded frontend", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	st, err := store.OpenSQLite(ctx, store.SQLiteOptions{
		Path: dbPath,
		TTL:  defaultGroupTTL,
	})
	if err != nil {
		logger.Error("failed to initialize sqlite store", "path", dbPath, "error", err)
		os.Exit(1)
	}

	workerCtx, cancelWorker := context.WithCancel(ctx)
	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		store.RunCleanupWorker(workerCtx, st, store.DefaultCleanupInterval, logger)
	}()

	srv := &http.Server{
		Addr:              addr,
		Handler:           server.New(distFS, st),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("starting fsplit server", "addr", addr, "dbPath", dbPath)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	exitCode := 0
	select {
	case err := <-errCh:
		if err != nil {
			logger.Error("server error", "error", err)
			exitCode = 1
		}
	case <-ctx.Done():
		logger.Info("shutting down server")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			logger.Error("graceful shutdown failed", "error", err)
			exitCode = 1
		}
	}

	cancelWorker()
	<-cleanupDone
	if err := st.Close(); err != nil {
		logger.Error("failed to close sqlite store", "error", err)
		exitCode = 1
	}

	if exitCode != 0 {
		os.Exit(exitCode)
	}
}
