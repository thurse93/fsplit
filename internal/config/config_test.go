package config_test

import (
	"fmt"
	"log/slog"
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
				"FSPLIT_LISTEN_ADDR":    "   ",
				"FSPLIT_DB_PATH":        "\t",
				"FSPLIT_GROUP_TTL_DAYS": "",
				"FSPLIT_ANNOUNCEMENT":   "  \n ",
				"FSPLIT_LOG_LEVEL":      " ",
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
			if cfg.DBPath != config.DefaultDBPath {
				t.Errorf("DBPath = %q, want %q", cfg.DBPath, config.DefaultDBPath)
			}
			if cfg.GroupTTLDays != config.DefaultGroupTTLDays {
				t.Errorf("GroupTTLDays = %d, want %d", cfg.GroupTTLDays, config.DefaultGroupTTLDays)
			}
			wantTTL := time.Duration(config.DefaultGroupTTLDays) * 24 * time.Hour
			if cfg.GroupTTL != wantTTL {
				t.Errorf("GroupTTL = %v, want %v", cfg.GroupTTL, wantTTL)
			}
			if cfg.Announcement != "" {
				t.Errorf("Announcement = %q, want empty", cfg.Announcement)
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
		"FSPLIT_LISTEN_ADDR":    " 127.0.0.1:9090 ",
		"FSPLIT_DB_PATH":        " /var/lib/fsplit/app.db ",
		"FSPLIT_GROUP_TTL_DAYS": " 30 ",
		"FSPLIT_ANNOUNCEMENT":   "  Maintenance at **03:00 UTC**.  \n",
		"FSPLIT_LOG_LEVEL":      " DEBUG ",
	}))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}

	if cfg.ListenAddr != "127.0.0.1:9090" {
		t.Errorf("ListenAddr = %q, want 127.0.0.1:9090", cfg.ListenAddr)
	}
	if cfg.DBPath != "/var/lib/fsplit/app.db" {
		t.Errorf("DBPath = %q, want /var/lib/fsplit/app.db", cfg.DBPath)
	}
	if cfg.GroupTTLDays != 30 {
		t.Errorf("GroupTTLDays = %d, want 30", cfg.GroupTTLDays)
	}
	if cfg.GroupTTL != 30*24*time.Hour {
		t.Errorf("GroupTTL = %v, want %v", cfg.GroupTTL, 30*24*time.Hour)
	}
	if cfg.Announcement != "Maintenance at **03:00 UTC**." {
		t.Errorf("Announcement = %q, want trimmed text", cfg.Announcement)
	}
	if cfg.LogLevel != slog.LevelDebug {
		t.Errorf("LogLevel = %v, want %v", cfg.LogLevel, slog.LevelDebug)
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
	t.Setenv("FSPLIT_DB_PATH", ":memory:")
	t.Setenv("FSPLIT_GROUP_TTL_DAYS", "14")
	t.Setenv("FSPLIT_ANNOUNCEMENT", "Hello")
	t.Setenv("FSPLIT_LOG_LEVEL", "warn")

	cfg, err := config.LoadFromEnv()
	if err != nil {
		t.Fatalf("LoadFromEnv() error = %v", err)
	}
	if cfg.ListenAddr != "[::1]:18080" || cfg.DBPath != ":memory:" || cfg.GroupTTLDays != 14 || cfg.Announcement != "Hello" || cfg.LogLevel != slog.LevelWarn {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}
