package config_test

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/thurse93/fsplit/internal/config"
)

func mapLookup(values map[string]string) func(string) (string, bool) {
	return func(key string) (string, bool) {
		v, ok := values[key]
		return v, ok
	}
}

func TestLoadDefaults(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		env  map[string]string
	}{
		{
			name: "unset variables",
			env:  map[string]string{},
		},
		{
			name: "empty and whitespace variables",
			env: map[string]string{
				"FSPLIT_LISTEN_ADDR":            "   ",
				"FSPLIT_SQLITE_PATH":            "\t",
				"FSPLIT_POSTGRES_DSN":           "  ",
				"FSPLIT_POSTGRES_PASSWORD":      "",
				"FSPLIT_POSTGRES_PASSWORD_FILE": " \t ",
				"FSPLIT_GROUP_TTL_DAYS":         "",
				"FSPLIT_GROUP_MAX_EVENTS":       " \t ",
				"FSPLIT_ANNOUNCEMENT":           "  \n ",
				"FSPLIT_PRIVACY_URL":            " \t ",
				"FSPLIT_IMPRINT_URL":            "\n ",
				"FSPLIT_LOG_LEVEL":              " ",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			cfg, err := config.Load(mapLookup(tc.env))
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}

			if cfg.ListenAddr != config.DefaultListenAddr {
				t.Errorf("ListenAddr = %q, want %q", cfg.ListenAddr, config.DefaultListenAddr)
			}
			if cfg.DBBackend != config.DBBackendSQLite {
				t.Errorf("DBBackend = %q, want %q", cfg.DBBackend, config.DBBackendSQLite)
			}
			if cfg.SQLitePath != config.DefaultSQLitePath {
				t.Errorf("SQLitePath = %q, want %q", cfg.SQLitePath, config.DefaultSQLitePath)
			}
			if cfg.PostgresDSN != "" || cfg.PostgresPassword != "" {
				t.Errorf("Postgres config = (%q, %q), want empty", cfg.PostgresDSN, cfg.PostgresPassword)
			}
			if cfg.GroupTTLDays != config.DefaultGroupTTLDays {
				t.Errorf("GroupTTLDays = %d, want %d", cfg.GroupTTLDays, config.DefaultGroupTTLDays)
			}
			if cfg.GroupMaxEvents != config.DefaultGroupMaxEvents {
				t.Errorf("GroupMaxEvents = %d, want %d", cfg.GroupMaxEvents, config.DefaultGroupMaxEvents)
			}
			wantTTL := time.Duration(config.DefaultGroupTTLDays) * 24 * time.Hour
			if cfg.GroupTTL != wantTTL {
				t.Errorf("GroupTTL = %v, want %v", cfg.GroupTTL, wantTTL)
			}
			if cfg.Announcement != "" {
				t.Errorf("Announcement = %q, want empty", cfg.Announcement)
			}
			if cfg.PrivacyURL != "" {
				t.Errorf("PrivacyURL = %q, want empty", cfg.PrivacyURL)
			}
			if cfg.ImprintURL != "" {
				t.Errorf("ImprintURL = %q, want empty", cfg.ImprintURL)
			}
			if cfg.LogLevel != config.DefaultLogLevel {
				t.Errorf("LogLevel = %v, want %v", cfg.LogLevel, config.DefaultLogLevel)
			}
		})
	}
}

func TestLoadCustomValues(t *testing.T) {
	t.Parallel()

	cfg, err := config.Load(mapLookup(map[string]string{
		"FSPLIT_LISTEN_ADDR":      " 127.0.0.1:9090 ",
		"FSPLIT_SQLITE_PATH":      " /var/lib/fsplit/app.db ",
		"FSPLIT_GROUP_TTL_DAYS":   " 30 ",
		"FSPLIT_GROUP_MAX_EVENTS": " 2500 ",
		"FSPLIT_ANNOUNCEMENT":     "  Maintenance at **03:00 UTC**.  \n",
		"FSPLIT_PRIVACY_URL":      "  https://legal.example.com/privacy  ",
		"FSPLIT_IMPRINT_URL":      "  https://legal.example.com/imprint  ",
		"FSPLIT_LOG_LEVEL":        " DEBUG ",
	}))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}

	if cfg.ListenAddr != "127.0.0.1:9090" {
		t.Errorf("ListenAddr = %q, want 127.0.0.1:9090", cfg.ListenAddr)
	}
	if cfg.DBBackend != config.DBBackendSQLite {
		t.Errorf("DBBackend = %q, want %q", cfg.DBBackend, config.DBBackendSQLite)
	}
	if cfg.SQLitePath != "/var/lib/fsplit/app.db" {
		t.Errorf("SQLitePath = %q, want /var/lib/fsplit/app.db", cfg.SQLitePath)
	}
	if cfg.GroupTTLDays != 30 {
		t.Errorf("GroupTTLDays = %d, want 30", cfg.GroupTTLDays)
	}
	if cfg.GroupTTL != 30*24*time.Hour {
		t.Errorf("GroupTTL = %v, want %v", cfg.GroupTTL, 30*24*time.Hour)
	}
	if cfg.GroupMaxEvents != 2500 {
		t.Errorf("GroupMaxEvents = %d, want 2500", cfg.GroupMaxEvents)
	}
	if cfg.Announcement != "Maintenance at **03:00 UTC**." {
		t.Errorf("Announcement = %q, want trimmed text", cfg.Announcement)
	}
	if cfg.PrivacyURL != "https://legal.example.com/privacy" {
		t.Errorf("PrivacyURL = %q, want trimmed URL", cfg.PrivacyURL)
	}
	if cfg.ImprintURL != "https://legal.example.com/imprint" {
		t.Errorf("ImprintURL = %q, want trimmed URL", cfg.ImprintURL)
	}
	if cfg.LogLevel != slog.LevelDebug {
		t.Errorf("LogLevel = %v, want %v", cfg.LogLevel, slog.LevelDebug)
	}
}

func TestLoadOperatorLegalURLs(t *testing.T) {
	t.Parallel()

	maxValidURL := "https://legal.example.com/" + strings.Repeat("a", 2048-len("https://legal.example.com/"))
	tooLongURL := maxValidURL + "a"

	t.Run("trims valid urls and treats whitespace as disabled", func(t *testing.T) {
		t.Parallel()

		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_PRIVACY_URL": "  https://legal.example.com/privacy?lang=de#top  ",
			"FSPLIT_IMPRINT_URL": "   ",
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.PrivacyURL != "https://legal.example.com/privacy?lang=de#top" {
			t.Fatalf("PrivacyURL = %q, want trimmed URL", cfg.PrivacyURL)
		}
		if cfg.ImprintURL != "" {
			t.Fatalf("ImprintURL = %q, want empty", cfg.ImprintURL)
		}
	})

	t.Run("accepts http, uppercase scheme, and exact max length 2048", func(t *testing.T) {
		t.Parallel()

		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_PRIVACY_URL": maxValidURL,
			"FSPLIT_IMPRINT_URL": "HTTP://legal.example.com:8080/imprint",
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.PrivacyURL != maxValidURL {
			t.Fatalf("PrivacyURL length = %d, want 2048", len(cfg.PrivacyURL))
		}
		if cfg.ImprintURL != "HTTP://legal.example.com:8080/imprint" {
			t.Fatalf("ImprintURL = %q, want HTTP URL", cfg.ImprintURL)
		}
	})

	invalidCases := []struct {
		name  string
		value string
	}{
		{"relative path", "/privacy"},
		{"scheme-relative", "//legal.example.com/privacy"},
		{"javascript scheme", "javascript:alert(1)"},
		{"mailto scheme", "mailto:ops@example.com"},
		{"ftp scheme", "ftp://example.com/privacy"},
		{"opaque url", "https:example.com/privacy"},
		{"missing host", "https:///privacy"},
		{"port without host", "https://:8080/privacy"},
		{"embedded space", "https://legal.example.com/my privacy"},
		{"embedded newline", "https://legal.example.com/privacy\nfoo"},
		{"embedded tab", "https://legal.example.com/privacy\tfoo"},
		{"null control char", "https://legal.example.com/privacy\x00"},
		{"del control char", "https://legal.example.com/privacy\x7f"},
		{"exceeds max length", tooLongURL},
	}

	for _, tc := range invalidCases {
		for _, envKey := range []string{"FSPLIT_PRIVACY_URL", "FSPLIT_IMPRINT_URL"} {
			t.Run(envKey+"_"+tc.name, func(t *testing.T) {
				t.Parallel()

				_, err := config.Load(mapLookup(map[string]string{
					envKey: tc.value,
				}))
				if err == nil {
					t.Fatalf("Load(%s=%q) error = nil, want error", envKey, tc.value)
				}
				if !strings.Contains(err.Error(), envKey) {
					t.Fatalf("Load() error = %q, want substring %q", err.Error(), envKey)
				}
			})
		}
	}
}

func TestLoadPostgresConfig(t *testing.T) {
	t.Parallel()

	t.Run("uri with embedded password", func(t *testing.T) {
		t.Parallel()

		dsn := "postgres://fsplit:secret123@localhost:5432/fsplit?sslmode=disable"
		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_POSTGRES_DSN": "  " + dsn + "  ",
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.DBBackend != config.DBBackendPostgres {
			t.Fatalf("DBBackend = %q, want %q", cfg.DBBackend, config.DBBackendPostgres)
		}
		if cfg.SQLitePath != "" {
			t.Fatalf("SQLitePath = %q, want empty", cfg.SQLitePath)
		}
		if cfg.PostgresDSN != dsn {
			t.Fatalf("PostgresDSN = %q, want %q", cfg.PostgresDSN, dsn)
		}
		if cfg.PostgresPassword != "" {
			t.Fatalf("PostgresPassword = %q, want empty", cfg.PostgresPassword)
		}
	})

	t.Run("uri with separate password preserves spaces", func(t *testing.T) {
		t.Parallel()

		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_POSTGRES_DSN":      "postgresql://fsplit@localhost:5432/fsplit?sslmode=disable",
			"FSPLIT_POSTGRES_PASSWORD": "  p@ss word!  ",
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.DBBackend != config.DBBackendPostgres {
			t.Fatalf("DBBackend = %q, want %q", cfg.DBBackend, config.DBBackendPostgres)
		}
		if cfg.PostgresPassword != "  p@ss word!  " {
			t.Fatalf("PostgresPassword = %q, want exact spaces preserved", cfg.PostgresPassword)
		}
	})

	t.Run("libpq keyword/value dsn with password file trims only trailing newlines", func(t *testing.T) {
		t.Parallel()

		secretFile := filepath.Join(t.TempDir(), "pg_password")
		if err := os.WriteFile(secretFile, []byte("  s3cr3t pass  \r\n\n"), 0o600); err != nil {
			t.Fatalf("WriteFile() error = %v", err)
		}

		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_POSTGRES_DSN":           "host=localhost port=5432 user=fsplit dbname=fsplit sslmode=disable",
			"FSPLIT_POSTGRES_PASSWORD_FILE": " " + secretFile + " ",
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.DBBackend != config.DBBackendPostgres {
			t.Fatalf("DBBackend = %q, want %q", cfg.DBBackend, config.DBBackendPostgres)
		}
		if cfg.PostgresPassword != "  s3cr3t pass  " {
			t.Fatalf("PostgresPassword = %q, want %q", cfg.PostgresPassword, "  s3cr3t pass  ")
		}
	})

	t.Run("password file containing only spaces is preserved as non-empty", func(t *testing.T) {
		t.Parallel()

		secretFile := filepath.Join(t.TempDir(), "pg_spaces")
		if err := os.WriteFile(secretFile, []byte("   \n"), 0o600); err != nil {
			t.Fatalf("WriteFile() error = %v", err)
		}

		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_POSTGRES_DSN":           "postgres://fsplit@localhost:5432/fsplit",
			"FSPLIT_POSTGRES_PASSWORD_FILE": secretFile,
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.PostgresPassword != "   " {
			t.Fatalf("PostgresPassword = %q, want %q", cfg.PostgresPassword, "   ")
		}
	})

	t.Run("libpq dsn with embedded quoted password", func(t *testing.T) {
		t.Parallel()

		dsn := `host=localhost dbname=fsplit user=fsplit password='my\'secret'`
		cfg, err := config.Load(mapLookup(map[string]string{
			"FSPLIT_POSTGRES_DSN": dsn,
		}))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.DBBackend != config.DBBackendPostgres || cfg.PostgresDSN != dsn {
			t.Fatalf("unexpected postgres config: %+v", cfg)
		}
	})
}

func TestLoadPostgresIgnoresAmbientPGPassword(t *testing.T) {
	t.Setenv("PGPASSWORD", "ambient-pg-password")

	cfg, err := config.Load(mapLookup(map[string]string{
		"FSPLIT_POSTGRES_DSN":      "postgres://fsplit@localhost:5432/fsplit?sslmode=disable",
		"FSPLIT_POSTGRES_PASSWORD": "explicit-fsplit-password",
	}))
	if err != nil {
		t.Fatalf("Load() error = %v, want nil despite ambient PGPASSWORD", err)
	}
	if cfg.DBBackend != config.DBBackendPostgres || cfg.PostgresPassword != "explicit-fsplit-password" {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}

func TestLoadPostgresValidationAndRedaction(t *testing.T) {
	t.Parallel()

	emptyFile := filepath.Join(t.TempDir(), "empty_secret.txt")
	if err := os.WriteFile(emptyFile, []byte("\r\n\n"), 0o600); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	validFile := filepath.Join(t.TempDir(), "valid_secret.txt")
	if err := os.WriteFile(validFile, []byte("file-secret\n"), 0o600); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	missingFile := filepath.Join(t.TempDir(), "does-not-exist-secret.txt")

	tests := []struct {
		name           string
		env            map[string]string
		wantErrPart    string
		forbidInErrMsg []string
	}{
		{
			name: "sqlite path combined with postgres dsn",
			env: map[string]string{
				"FSPLIT_SQLITE_PATH":  config.DefaultSQLitePath,
				"FSPLIT_POSTGRES_DSN": "postgres://fsplit:topsecret@localhost:5432/fsplit",
			},
			wantErrPart:    "FSPLIT_SQLITE_PATH",
			forbidInErrMsg: []string{"topsecret"},
		},
		{
			name: "sqlite path combined with postgres password",
			env: map[string]string{
				"FSPLIT_SQLITE_PATH":       "/tmp/fsplit.db",
				"FSPLIT_POSTGRES_PASSWORD": "topsecret",
			},
			wantErrPart:    "FSPLIT_SQLITE_PATH",
			forbidInErrMsg: []string{"topsecret"},
		},
		{
			name: "sqlite path combined with postgres password file",
			env: map[string]string{
				"FSPLIT_SQLITE_PATH":            "/tmp/fsplit.db",
				"FSPLIT_POSTGRES_PASSWORD_FILE": validFile,
			},
			wantErrPart:    "FSPLIT_SQLITE_PATH",
			forbidInErrMsg: []string{validFile, "file-secret"},
		},
		{
			name: "postgres password without dsn",
			env: map[string]string{
				"FSPLIT_POSTGRES_PASSWORD": "topsecret",
			},
			wantErrPart:    "FSPLIT_POSTGRES_DSN is required",
			forbidInErrMsg: []string{"topsecret"},
		},
		{
			name: "postgres password file without dsn",
			env: map[string]string{
				"FSPLIT_POSTGRES_PASSWORD_FILE": validFile,
			},
			wantErrPart:    "FSPLIT_POSTGRES_DSN is required",
			forbidInErrMsg: []string{validFile, "file-secret"},
		},
		{
			name: "both postgres password and password file set",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":           "postgres://fsplit@localhost:5432/fsplit",
				"FSPLIT_POSTGRES_PASSWORD":      "topsecret",
				"FSPLIT_POSTGRES_PASSWORD_FILE": validFile,
			},
			wantErrPart:    "cannot both be set",
			forbidInErrMsg: []string{"topsecret", validFile, "file-secret"},
		},
		{
			name: "uri userinfo password combined with postgres password",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":      "postgres://fsplit:dsnsecret@localhost:5432/fsplit",
				"FSPLIT_POSTGRES_PASSWORD": "envsecret",
			},
			wantErrPart:    "already contains a password",
			forbidInErrMsg: []string{"dsnsecret", "envsecret"},
		},
		{
			name: "uri userinfo password combined with password file",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":           "postgresql://fsplit:dsnsecret@localhost:5432/fsplit",
				"FSPLIT_POSTGRES_PASSWORD_FILE": validFile,
			},
			wantErrPart:    "already contains a password",
			forbidInErrMsg: []string{"dsnsecret", validFile, "file-secret"},
		},
		{
			name: "uri query password combined with postgres password",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":      "postgres://fsplit@localhost:5432/fsplit?password=querysecret",
				"FSPLIT_POSTGRES_PASSWORD": "envsecret",
			},
			wantErrPart:    "already contains a password",
			forbidInErrMsg: []string{"querysecret", "envsecret"},
		},
		{
			name: "libpq password combined with postgres password",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":      "host=localhost dbname=fsplit password=libpqsecret",
				"FSPLIT_POSTGRES_PASSWORD": "envsecret",
			},
			wantErrPart:    "already contains a password",
			forbidInErrMsg: []string{"libpqsecret", "envsecret"},
		},
		{
			name: "libpq password combined with password file",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":           "host=localhost dbname=fsplit password='libpq secret'",
				"FSPLIT_POSTGRES_PASSWORD_FILE": validFile,
			},
			wantErrPart:    "already contains a password",
			forbidInErrMsg: []string{"libpq secret", validFile, "file-secret"},
		},
		{
			name: "invalid postgres dsn does not leak raw dsn or password",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN": "postgres://fsplit:leakedsecret@localhost:notaport/fsplit",
			},
			wantErrPart:    "invalid FSPLIT_POSTGRES_DSN",
			forbidInErrMsg: []string{"leakedsecret", "notaport"},
		},
		{
			name: "malformed libpq dsn does not leak raw dsn or password",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN": "host=localhost password='unterminatedsecret",
			},
			wantErrPart:    "invalid FSPLIT_POSTGRES_DSN",
			forbidInErrMsg: []string{"unterminatedsecret"},
		},
		{
			name: "missing password file does not leak file path",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":           "postgres://fsplit@localhost:5432/fsplit",
				"FSPLIT_POSTGRES_PASSWORD_FILE": missingFile,
			},
			wantErrPart:    "FSPLIT_POSTGRES_PASSWORD_FILE",
			forbidInErrMsg: []string{missingFile, "does-not-exist-secret.txt"},
		},
		{
			name: "empty password file does not leak file path",
			env: map[string]string{
				"FSPLIT_POSTGRES_DSN":           "postgres://fsplit@localhost:5432/fsplit",
				"FSPLIT_POSTGRES_PASSWORD_FILE": emptyFile,
			},
			wantErrPart:    "FSPLIT_POSTGRES_PASSWORD_FILE",
			forbidInErrMsg: []string{emptyFile, "empty_secret.txt"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			_, err := config.Load(mapLookup(tc.env))
			if err == nil {
				t.Fatalf("Load() error = nil, want error containing %q", tc.wantErrPart)
			}
			errMsg := err.Error()
			if !strings.Contains(errMsg, tc.wantErrPart) {
				t.Fatalf("Load() error = %q, want substring %q", errMsg, tc.wantErrPart)
			}
			for _, forbidden := range tc.forbidInErrMsg {
				if strings.Contains(errMsg, forbidden) {
					t.Fatalf("Load() error = %q leaked sensitive substring %q", errMsg, forbidden)
				}
			}
		})
	}
}

func TestLoadTTLDisabledWhenZero(t *testing.T) {
	t.Parallel()

	cfg, err := config.Load(mapLookup(map[string]string{
		"FSPLIT_GROUP_TTL_DAYS": "0",
	}))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.GroupTTLDays != 0 || cfg.GroupTTL != 0 {
		t.Fatalf("TTL = (%d days, %v), want (0, 0)", cfg.GroupTTLDays, cfg.GroupTTL)
	}
}

func TestLoadGroupMaxEventsDisabledWhenZero(t *testing.T) {
	t.Parallel()

	cfg, err := config.Load(mapLookup(map[string]string{
		"FSPLIT_GROUP_MAX_EVENTS": "0",
	}))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.GroupMaxEvents != 0 {
		t.Fatalf("GroupMaxEvents = %d, want 0", cfg.GroupMaxEvents)
	}
}

func TestLoadLogLevels(t *testing.T) {
	t.Parallel()

	tests := []struct {
		raw  string
		want slog.Level
	}{
		{raw: "debug", want: slog.LevelDebug},
		{raw: "INFO", want: slog.LevelInfo},
		{raw: "Warn", want: slog.LevelWarn},
		{raw: "error", want: slog.LevelError},
	}

	for _, tc := range tests {
		t.Run(tc.raw, func(t *testing.T) {
			t.Parallel()

			cfg, err := config.Load(mapLookup(map[string]string{
				"FSPLIT_LOG_LEVEL": tc.raw,
			}))
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}
			if cfg.LogLevel != tc.want {
				t.Fatalf("LogLevel = %v, want %v", cfg.LogLevel, tc.want)
			}
		})
	}
}

func TestLoadLogFormat(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		env     map[string]string
		want    config.LogFormat
		wantErr string
	}{
		{
			name: "default when unset",
			env:  map[string]string{},
			want: config.LogFormatText,
		},
		{
			name: "explicit text",
			env:  map[string]string{"FSPLIT_LOG_FORMAT": "text"},
			want: config.LogFormatText,
		},
		{
			name: "explicit json case-insensitive and trimmed",
			env:  map[string]string{"FSPLIT_LOG_FORMAT": "  JsOn  "},
			want: config.LogFormatJSON,
		},
		{
			name:    "invalid format rejected",
			env:     map[string]string{"FSPLIT_LOG_FORMAT": "yaml"},
			wantErr: "invalid FSPLIT_LOG_FORMAT",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			cfg, err := config.Load(mapLookup(tc.env))
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("Load() error = %v, want substring %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("Load() unexpected error: %v", err)
			}
			if cfg.LogFormat != tc.want {
				t.Fatalf("cfg.LogFormat = %q, want %q", cfg.LogFormat, tc.want)
			}
		})
	}
}

func TestResolveLogFormatBestEffort(t *testing.T) {
	t.Parallel()

	if got := config.ResolveLogFormat(mapLookup(map[string]string{})); got != config.LogFormatText {
		t.Fatalf("ResolveLogFormat(unset) = %q, want %q", got, config.LogFormatText)
	}
	if got := config.ResolveLogFormat(mapLookup(map[string]string{"FSPLIT_LOG_FORMAT": "JSON"})); got != config.LogFormatJSON {
		t.Fatalf("ResolveLogFormat(JSON) = %q, want %q", got, config.LogFormatJSON)
	}
	if got := config.ResolveLogFormat(mapLookup(map[string]string{"FSPLIT_LOG_FORMAT": "invalid"})); got != config.LogFormatText {
		t.Fatalf("ResolveLogFormat(invalid) = %q, want fallback %q", got, config.LogFormatText)
	}
}

func TestLoadPopularCurrencies(t *testing.T) {
	t.Run("defaults when unset or whitespace", func(t *testing.T) {
		for _, raw := range []string{"", "   "} {
			cfg, err := config.Load(func(key string) (string, bool) {
				if key == "FSPLIT_POPULAR_CURRENCIES" && raw != "" {
					return raw, true
				}
				return "", false
			})
			if err != nil {
				t.Fatalf("Load(%q) unexpected error: %v", raw, err)
			}
			want := config.DefaultPopularCurrencies()
			if !slices.Equal(cfg.PopularCurrencies, want) {
				t.Fatalf("got %v, want %v", cfg.PopularCurrencies, want)
			}
		}
	})

	t.Run("normalizes trims and deduplicates preserving order", func(t *testing.T) {
		cfg, err := config.Load(func(key string) (string, bool) {
			if key == "FSPLIT_POPULAR_CURRENCIES" {
				return " chf, eur , CHF , usd, EUR ", true
			}
			return "", false
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		want := []string{"CHF", "EUR", "USD"}
		if !slices.Equal(cfg.PopularCurrencies, want) {
			t.Fatalf("got %v, want %v", cfg.PopularCurrencies, want)
		}
	})

	t.Run("rejects invalid entries fail-fast", func(t *testing.T) {
		tooMany := make([]string, 51)
		for i := range tooMany {
			tooMany[i] = fmt.Sprintf("A%c%c", 'A'+(i/26), 'A'+(i%26))
		}
		invalid := []string{
			"EUR,,USD",
			",EUR",
			"EUR,",
			",",
			"EURO",
			"EU",
			"EU1",
			"ÄUR",
			strings.Join(tooMany, ","),
		}
		for _, raw := range invalid {
			if _, err := config.Load(func(key string) (string, bool) {
				if key == "FSPLIT_POPULAR_CURRENCIES" {
					return raw, true
				}
				return "", false
			}); err == nil {
				t.Fatalf("expected error for FSPLIT_POPULAR_CURRENCIES=%q, got nil", raw)
			}
		}
	})
}

func TestLoadValidationErrors(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		env         map[string]string
		wantErrPart string
	}{
		{
			name:        "listen addr missing colon",
			env:         map[string]string{"FSPLIT_LISTEN_ADDR": "8080"},
			wantErrPart: "FSPLIT_LISTEN_ADDR",
		},
		{
			name:        "listen addr missing port",
			env:         map[string]string{"FSPLIT_LISTEN_ADDR": "127.0.0.1:"},
			wantErrPart: "FSPLIT_LISTEN_ADDR",
		},
		{
			name:        "negative ttl",
			env:         map[string]string{"FSPLIT_GROUP_TTL_DAYS": "-1"},
			wantErrPart: "FSPLIT_GROUP_TTL_DAYS",
		},
		{
			name:        "non-integer ttl",
			env:         map[string]string{"FSPLIT_GROUP_TTL_DAYS": "30d"},
			wantErrPart: "FSPLIT_GROUP_TTL_DAYS",
		},
		{
			name:        "overflow ttl",
			env:         map[string]string{"FSPLIT_GROUP_TTL_DAYS": "999999"},
			wantErrPart: "FSPLIT_GROUP_TTL_DAYS",
		},
		{
			name:        "negative group max events",
			env:         map[string]string{"FSPLIT_GROUP_MAX_EVENTS": "-1"},
			wantErrPart: "FSPLIT_GROUP_MAX_EVENTS",
		},
		{
			name:        "non-integer group max events",
			env:         map[string]string{"FSPLIT_GROUP_MAX_EVENTS": "5000e"},
			wantErrPart: "FSPLIT_GROUP_MAX_EVENTS",
		},
		{
			name:        "float group max events",
			env:         map[string]string{"FSPLIT_GROUP_MAX_EVENTS": "10.5"},
			wantErrPart: "FSPLIT_GROUP_MAX_EVENTS",
		},
		{
			name:        "unknown log level",
			env:         map[string]string{"FSPLIT_LOG_LEVEL": "trace"},
			wantErrPart: "FSPLIT_LOG_LEVEL",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			_, err := config.Load(mapLookup(tc.env))
			if err == nil {
				t.Fatalf("Load() error = nil, want error containing %q", tc.wantErrPart)
			}
			if !strings.Contains(err.Error(), tc.wantErrPart) {
				t.Fatalf("Load() error = %q, want substring %q", err.Error(), tc.wantErrPart)
			}
		})
	}
}

func TestLoadFromEnv(t *testing.T) {
	t.Setenv("FSPLIT_LISTEN_ADDR", "[::1]:18080")
	t.Setenv("FSPLIT_SQLITE_PATH", ":memory:")
	t.Setenv("FSPLIT_POSTGRES_DSN", "")
	t.Setenv("FSPLIT_POSTGRES_PASSWORD", "")
	t.Setenv("FSPLIT_POSTGRES_PASSWORD_FILE", "")
	t.Setenv("FSPLIT_GROUP_TTL_DAYS", "14")
	t.Setenv("FSPLIT_GROUP_MAX_EVENTS", "1234")
	t.Setenv("FSPLIT_ANNOUNCEMENT", "Hello")
	t.Setenv("FSPLIT_PRIVACY_URL", "https://legal.example.com/privacy")
	t.Setenv("FSPLIT_IMPRINT_URL", "https://legal.example.com/imprint")
	t.Setenv("FSPLIT_LOG_LEVEL", "warn")

	cfg, err := config.LoadFromEnv()
	if err != nil {
		t.Fatalf("LoadFromEnv() error = %v", err)
	}
	if cfg.ListenAddr != "[::1]:18080" ||
		cfg.DBBackend != config.DBBackendSQLite ||
		cfg.SQLitePath != ":memory:" ||
		cfg.GroupTTLDays != 14 ||
		cfg.GroupMaxEvents != 1234 ||
		cfg.Announcement != "Hello" ||
		cfg.PrivacyURL != "https://legal.example.com/privacy" ||
		cfg.ImprintURL != "https://legal.example.com/imprint" ||
		cfg.LogLevel != slog.LevelWarn {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}
