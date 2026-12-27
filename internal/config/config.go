package config

import (
	"fmt"
	"log/slog"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultListenAddr   = ":8080"
	DefaultDBPath       = "./data/fsplit.db"
	DefaultGroupTTLDays = 365
	DefaultLogLevel     = slog.LevelInfo

	// Upper bound (~100 years) to prevent time.Duration int64 overflow (~292 years).
	maxGroupTTLDays      = 36500
	maxPopularCurrencies = 50
)

var defaultPopularCurrencies = []string{
	"USD",
	"EUR",
	"GBP",
	"CHF",
	"JPY",
	"CAD",
	"AUD",
	"PLN",
	"CZK",
	"SEK",
	"NOK",
	"DKK",
}

// DefaultPopularCurrencies returns a fresh copy of the built-in priority ISO-4217 currency list.
func DefaultPopularCurrencies() []string {
	return slices.Clone(defaultPopularCurrencies)
}

// Config holds the validated runtime configuration of the fsplit server.
type Config struct {
	ListenAddr        string
	DBPath            string
	GroupTTLDays      int
	GroupTTL          time.Duration
	Announcement      string
	PopularCurrencies []string
	LogLevel          slog.Level
}

// LoadFromEnv loads and validates server configuration from process environment variables.
func LoadFromEnv() (Config, error) {
	return Load(os.LookupEnv)
}

// Load parses and validates server configuration using the provided lookup function.
func Load(lookup func(string) (string, bool)) (Config, error) {
	listenAddr := lookupTrimmed(lookup, "FSPLIT_LISTEN_ADDR")
	if listenAddr == "" {
		listenAddr = DefaultListenAddr
	}
	if _, port, err := net.SplitHostPort(listenAddr); err != nil || port == "" {
		return Config{}, fmt.Errorf("invalid FSPLIT_LISTEN_ADDR %q: expected host:port or :port", listenAddr)
	}

	dbPath := lookupTrimmed(lookup, "FSPLIT_DB_PATH")
	if dbPath == "" {
		dbPath = DefaultDBPath
	}

	ttlDays := DefaultGroupTTLDays
	if rawTTL := lookupTrimmed(lookup, "FSPLIT_GROUP_TTL_DAYS"); rawTTL != "" {
		parsed, err := strconv.Atoi(rawTTL)
		if err != nil {
			return Config{}, fmt.Errorf("invalid FSPLIT_GROUP_TTL_DAYS %q: must be an integer", rawTTL)
		}
		if parsed < 0 {
			return Config{}, fmt.Errorf("invalid FSPLIT_GROUP_TTL_DAYS %d: must be >= 0", parsed)
		}
		if parsed > maxGroupTTLDays {
			return Config{}, fmt.Errorf("invalid FSPLIT_GROUP_TTL_DAYS %d: must be <= %d", parsed, maxGroupTTLDays)
		}
		ttlDays = parsed
	}

	logLevel := DefaultLogLevel
	if rawLevel := lookupTrimmed(lookup, "FSPLIT_LOG_LEVEL"); rawLevel != "" {
		parsed, err := parseLogLevel(rawLevel)
		if err != nil {
			return Config{}, err
		}
		logLevel = parsed
	}

	announcement := lookupTrimmed(lookup, "FSPLIT_ANNOUNCEMENT")

	popularCurrencies := DefaultPopularCurrencies()
	if rawCurrencies := lookupTrimmed(lookup, "FSPLIT_POPULAR_CURRENCIES"); rawCurrencies != "" {
		parsed, err := parsePopularCurrencies(rawCurrencies)
		if err != nil {
			return Config{}, err
		}
		popularCurrencies = parsed
	}

	return Config{
		ListenAddr:        listenAddr,
		DBPath:            dbPath,
		GroupTTLDays:      ttlDays,
		GroupTTL:          time.Duration(ttlDays) * 24 * time.Hour,
		Announcement:      announcement,
		PopularCurrencies: popularCurrencies,
		LogLevel:          logLevel,
	}, nil
}

func lookupTrimmed(lookup func(string) (string, bool), key string) string {
	val, ok := lookup(key)
	if !ok {
		return ""
	}
	return strings.TrimSpace(val)
}

func parseLogLevel(raw string) (slog.Level, error) {
	switch strings.ToLower(raw) {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return 0, fmt.Errorf("invalid FSPLIT_LOG_LEVEL %q: must be one of debug, info, warn, error", raw)
	}
}

func parsePopularCurrencies(raw string) ([]string, error) {
	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	result := make([]string, 0, len(parts))

	for _, part := range parts {
		code := strings.ToUpper(strings.TrimSpace(part))
		if code == "" {
			return nil, fmt.Errorf("invalid FSPLIT_POPULAR_CURRENCIES %q: contains empty currency code", raw)
		}
		if !isISO4217Code(code) {
			return nil, fmt.Errorf("invalid FSPLIT_POPULAR_CURRENCIES %q: %q must be a 3-letter ASCII code", raw, code)
		}
		if _, exists := seen[code]; exists {
			continue
		}
		seen[code] = struct{}{}
		result = append(result, code)
		if len(result) > maxPopularCurrencies {
			return nil, fmt.Errorf("invalid FSPLIT_POPULAR_CURRENCIES: must contain at most %d unique currency codes", maxPopularCurrencies)
		}
	}

	return result, nil
}

func isISO4217Code(code string) bool {
	if len(code) != 3 {
		return false
	}
	for i := 0; i < 3; i++ {
		if code[i] < 'A' || code[i] > 'Z' {
			return false
		}
	}
	return true
}
