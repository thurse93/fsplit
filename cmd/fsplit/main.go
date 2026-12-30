package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/thurse93/fsplit/internal/config"
	"github.com/thurse93/fsplit/internal/server"
	"github.com/thurse93/fsplit/internal/store"
	"github.com/thurse93/fsplit/web"
)

const healthcheckTimeout = 3 * time.Second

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
			Path:      cfg.SQLitePath,
			TTL:       cfg.GroupTTL,
			MaxEvents: cfg.GroupMaxEvents,
		})
	case config.DBBackendPostgres:
		return store.OpenPostgres(ctx, store.PostgresOptions{
			DSN:       cfg.PostgresDSN,
			Password:  cfg.PostgresPassword,
			TTL:       cfg.GroupTTL,
			MaxEvents: cfg.GroupMaxEvents,
		})
	default:
		return nil, errors.New("unsupported database backend")
	}
}

func resolveHealthcheckURL(lookup func(string) (string, bool)) (string, error) {
	listenAddr := ""
	if raw, ok := lookup("FSPLIT_LISTEN_ADDR"); ok {
		listenAddr = strings.TrimSpace(raw)
	}
	if listenAddr == "" {
		listenAddr = config.DefaultListenAddr
	}

	host, port, err := net.SplitHostPort(listenAddr)
	if err != nil || port == "" {
		return "", fmt.Errorf("invalid FSPLIT_LISTEN_ADDR %q: expected host:port or :port", listenAddr)
	}

	// Map wildcard bind addresses to their corresponding loopback address.
	if host == "" {
		host = "127.0.0.1"
	} else if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		if ip.To4() != nil {
			host = "127.0.0.1"
		} else {
			host = "::1"
		}
	}

	return "http://" + net.JoinHostPort(host, port) + "/healthz", nil
}

func runHealthcheck(ctx context.Context, targetURL string, client *http.Client) error {
	ctx, cancel := context.WithTimeout(ctx, healthcheckTimeout)
	defer cancel()

	if client == nil {
		client = &http.Client{
			Timeout: healthcheckTimeout,
			// Bypass proxy environment variables so loopback probes never route externally.
			Transport: &http.Transport{
				Proxy: nil,
			},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return fmt.Errorf("create healthcheck request: %w", err)
	}

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("request %s: %w", targetURL, err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck returned status %d", resp.StatusCode)
	}
	return nil
}

func main() {
	healthcheck := flag.Bool("healthcheck", false, "probe local /healthz endpoint and exit with status 0 if healthy")
	flag.Parse()

	if *healthcheck {
		targetURL, err := resolveHealthcheckURL(os.LookupEnv)
		if err != nil {
			fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
			os.Exit(1)
		}
		if err := runHealthcheck(context.Background(), targetURL, nil); err != nil {
			fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
			os.Exit(1)
		}
		return
	}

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
			server.WithPrivacyURL(cfg.PrivacyURL),
			server.WithImprintURL(cfg.ImprintURL),
			server.WithGroupTTLDays(cfg.GroupTTLDays),
			server.WithGroupMaxEvents(cfg.GroupMaxEvents),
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
			"groupMaxEvents", cfg.GroupMaxEvents,
			"logLevel", cfg.LogLevel.String(),
			"logFormat", string(cfg.LogFormat),
			"announcementConfigured", cfg.Announcement != "",
			"popularCurrencies", cfg.PopularCurrencies,
			"privacyURLConfigured", cfg.PrivacyURL != "",
			"imprintURLConfigured", cfg.ImprintURL != "",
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
