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

	"github.com/thurse93/fsplit/internal/config"
	"github.com/thurse93/fsplit/internal/server"
	"github.com/thurse93/fsplit/internal/store"
	"github.com/thurse93/fsplit/web"
)

func newLogHandler(format config.LogFormat, level slog.Level) slog.Handler {
	opts := &slog.HandlerOptions{
		Level: level,
	}
	if format == config.LogFormatJSON {
		return slog.NewJSONHandler(os.Stdout, opts)
	}
	return slog.NewTextHandler(os.Stdout, opts)
}

func openStore(ctx context.Context, cfg config.Config) (store.Store, error) {
	switch cfg.DBBackend {
	case config.DBBackendSQLite:
		return store.OpenSQLite(ctx, store.SQLiteOptions{
			Path: cfg.SQLitePath,
			TTL:  cfg.GroupTTL,
		})
	case config.DBBackendPostgres:
		return store.OpenPostgres(ctx, store.PostgresOptions{
			DSN:      cfg.PostgresDSN,
			Password: cfg.PostgresPassword,
			TTL:      cfg.GroupTTL,
		})
	default:
		return nil, errors.New("unsupported database backend")
	}
}

func main() {
	bootstrapLogger := slog.New(newLogHandler(config.ResolveLogFormatFromEnv(), config.DefaultLogLevel))

	cfg, err := config.LoadFromEnv()
	if err != nil {
		bootstrapLogger.Error("invalid configuration", "error", err)
		os.Exit(1)
	}

	logHandler := newLogHandler(cfg.LogFormat, cfg.LogLevel)
	logger := slog.New(logHandler)
	slog.SetDefault(logger)

	distFS, err := web.DistFS()
	if err != nil {
		logger.Error("failed to initialize embedded frontend", "error", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	st, err := openStore(ctx, cfg)
	if err != nil {
		if cfg.DBBackend == config.DBBackendSQLite {
			logger.Error("failed to initialize store",
				"dbBackend", string(cfg.DBBackend),
				"sqlitePath", cfg.SQLitePath,
				"error", err,
			)
		} else {
			logger.Error("failed to initialize store",
				"dbBackend", string(cfg.DBBackend),
				"error", err,
			)
		}
		os.Exit(1)
	}

	workerCtx, cancelWorker := context.WithCancel(ctx)
	cleanupDone := make(chan struct{})
	if cfg.GroupTTL > 0 {
		go func() {
			defer close(cleanupDone)
			store.RunCleanupWorker(workerCtx, st, store.DefaultCleanupInterval, logger)
		}()
	} else {
		logger.Info("group ttl cleanup disabled")
		close(cleanupDone)
	}

	srv := &http.Server{
		Addr: cfg.ListenAddr,
		Handler: server.New(
			distFS,
			st,
			server.WithPopularCurrencies(cfg.PopularCurrencies),
			server.WithAnnouncement(cfg.Announcement),
			server.WithLogger(logger),
		),
		ErrorLog:          slog.NewLogLogger(logHandler, slog.LevelWarn),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		startAttrs := []any{
			"addr", cfg.ListenAddr,
			"dbBackend", string(cfg.DBBackend),
		}
		if cfg.DBBackend == config.DBBackendSQLite {
			startAttrs = append(startAttrs, "sqlitePath", cfg.SQLitePath)
		}
		startAttrs = append(startAttrs,
			"groupTTLDays", cfg.GroupTTLDays,
			"logLevel", cfg.LogLevel.String(),
			"logFormat", string(cfg.LogFormat),
			"announcementConfigured", cfg.Announcement != "",
			"popularCurrencies", cfg.PopularCurrencies,
		)
		logger.Info("starting fsplit server", startAttrs...)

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
		logger.Error("failed to close store", "dbBackend", string(cfg.DBBackend), "error", err)
		exitCode = 1
	}

	if exitCode != 0 {
		os.Exit(exitCode)
	}
}
