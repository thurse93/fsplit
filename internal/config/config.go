package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5/pgxpool"
)

// LogFormat defines the structured log output format.
type LogFormat string

const (
	LogFormatText LogFormat = "text"
	LogFormatJSON LogFormat = "json"
)

// DBBackend identifies the configured persistence backend.
type DBBackend string

const (
	DBBackendSQLite   DBBackend = "sqlite"
	DBBackendPostgres DBBackend = "postgres"
)

const (
	DefaultListenAddr     = ":8080"
	DefaultSQLitePath     = "./data/fsplit.db"
	DefaultGroupTTLDays   = 365
	DefaultGroupMaxEvents = 5000
	DefaultLogLevel       = slog.LevelInfo
	DefaultLogFormat      = LogFormatText

	// Upper bound (~100 years) to prevent time.Duration int64 overflow (~292 years).
	maxGroupTTLDays      = 36500
	maxPopularCurrencies = 50
	maxOperatorURLLength = 2048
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
	DBBackend         DBBackend
	SQLitePath        string
	PostgresDSN       string
	PostgresPassword  string
	GroupTTLDays      int
	GroupTTL          time.Duration
	GroupMaxEvents    int
	Announcement      string
	PopularCurrencies []string
	PrivacyURL        string
	ImprintURL        string
	LogLevel          slog.Level
	LogFormat         LogFormat
}

// LoadFromEnv loads and validates server configuration from process environment variables.
func LoadFromEnv() (Config, error) {
	return Load(os.LookupEnv)
}

// ResolveLogFormatFromEnv performs a best-effort lookup of FSPLIT_LOG_FORMAT for
// bootstrap logging before full configuration validation completes.
func ResolveLogFormatFromEnv() LogFormat {
	return ResolveLogFormat(os.LookupEnv)
}

// ResolveLogFormat returns the parsed FSPLIT_LOG_FORMAT or DefaultLogFormat if unset or invalid.
func ResolveLogFormat(lookup func(string) (string, bool)) LogFormat {
	rawFormat := lookupTrimmed(lookup, "FSPLIT_LOG_FORMAT")
	if rawFormat == "" {
		return DefaultLogFormat
	}
	parsed, err := parseLogFormat(rawFormat)
	if err != nil {
		return DefaultLogFormat
	}
	return parsed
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

	dbBackend, sqlitePath, postgresDSN, postgresPassword, err := loadDatabaseConfig(lookup)
	if err != nil {
		return Config{}, err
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

	maxEvents := DefaultGroupMaxEvents
	if rawMaxEvents := lookupTrimmed(lookup, "FSPLIT_GROUP_MAX_EVENTS"); rawMaxEvents != "" {
		parsed, err := strconv.Atoi(rawMaxEvents)
		if err != nil {
			return Config{}, fmt.Errorf("invalid FSPLIT_GROUP_MAX_EVENTS %q: must be an integer", rawMaxEvents)
		}
		if parsed < 0 {
			return Config{}, fmt.Errorf("invalid FSPLIT_GROUP_MAX_EVENTS %d: must be >= 0", parsed)
		}
		maxEvents = parsed
	}

	logLevel := DefaultLogLevel
	if rawLevel := lookupTrimmed(lookup, "FSPLIT_LOG_LEVEL"); rawLevel != "" {
		parsed, err := parseLogLevel(rawLevel)
		if err != nil {
			return Config{}, err
		}
		logLevel = parsed
	}

	logFormat := DefaultLogFormat
	if rawFormat := lookupTrimmed(lookup, "FSPLIT_LOG_FORMAT"); rawFormat != "" {
		parsed, err := parseLogFormat(rawFormat)
		if err != nil {
			return Config{}, err
		}
		logFormat = parsed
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

	privacyURL, err := parseOperatorURL("FSPLIT_PRIVACY_URL", lookupTrimmed(lookup, "FSPLIT_PRIVACY_URL"))
	if err != nil {
		return Config{}, err
	}

	imprintURL, err := parseOperatorURL("FSPLIT_IMPRINT_URL", lookupTrimmed(lookup, "FSPLIT_IMPRINT_URL"))
	if err != nil {
		return Config{}, err
	}

	return Config{
		ListenAddr:        listenAddr,
		DBBackend:         dbBackend,
		SQLitePath:        sqlitePath,
		PostgresDSN:       postgresDSN,
		PostgresPassword:  postgresPassword,
		GroupTTLDays:      ttlDays,
		GroupTTL:          time.Duration(ttlDays) * 24 * time.Hour,
		GroupMaxEvents:    maxEvents,
		Announcement:      announcement,
		PopularCurrencies: popularCurrencies,
		PrivacyURL:        privacyURL,
		ImprintURL:        imprintURL,
		LogLevel:          logLevel,
		LogFormat:         logFormat,
	}, nil
}

func loadDatabaseConfig(lookup func(string) (string, bool)) (DBBackend, string, string, string, error) {
	sqlitePath := lookupTrimmed(lookup, "FSPLIT_SQLITE_PATH")
	postgresDSN := lookupTrimmed(lookup, "FSPLIT_POSTGRES_DSN")
	// Preserve leading/trailing spaces in raw passwords.
	postgresPassword, _ := lookup("FSPLIT_POSTGRES_PASSWORD")
	postgresPasswordFile := lookupTrimmed(lookup, "FSPLIT_POSTGRES_PASSWORD_FILE")

	hasSQLite := sqlitePath != ""
	hasPostgresDSN := postgresDSN != ""
	hasPostgresPassword := postgresPassword != ""
	hasPostgresPasswordFile := postgresPasswordFile != ""
	hasAnyPostgres := hasPostgresDSN || hasPostgresPassword || hasPostgresPasswordFile

	if hasSQLite && hasAnyPostgres {
		return "", "", "", "", errors.New("invalid database configuration: FSPLIT_SQLITE_PATH cannot be combined with FSPLIT_POSTGRES_* variables")
	}

	if !hasAnyPostgres {
		if sqlitePath == "" {
			sqlitePath = DefaultSQLitePath
		}
		return DBBackendSQLite, sqlitePath, "", "", nil
	}

	if !hasPostgresDSN {
		return "", "", "", "", errors.New("invalid database configuration: FSPLIT_POSTGRES_DSN is required when FSPLIT_POSTGRES_PASSWORD or FSPLIT_POSTGRES_PASSWORD_FILE is set")
	}

	if hasPostgresPassword && hasPostgresPasswordFile {
		return "", "", "", "", errors.New("invalid database configuration: FSPLIT_POSTGRES_PASSWORD and FSPLIT_POSTGRES_PASSWORD_FILE cannot both be set")
	}

	// Inspect the raw DSN string directly so ambient PG* environment variables (e.g. PGPASSWORD)
	// cannot trigger false positives.
	dsnHasPassword, err := postgresDSNContainsPassword(postgresDSN)
	if err != nil {
		return "", "", "", "", errors.New("invalid FSPLIT_POSTGRES_DSN: failed to parse PostgreSQL connection string")
	}
	if dsnHasPassword && (hasPostgresPassword || hasPostgresPasswordFile) {
		return "", "", "", "", errors.New("invalid database configuration: FSPLIT_POSTGRES_DSN already contains a password and cannot be combined with FSPLIT_POSTGRES_PASSWORD or FSPLIT_POSTGRES_PASSWORD_FILE")
	}

	// Validate DSN syntax fail-fast without echoing the raw DSN or pgx parse error.
	if _, err := pgxpool.ParseConfig(postgresDSN); err != nil {
		return "", "", "", "", errors.New("invalid FSPLIT_POSTGRES_DSN: failed to parse PostgreSQL connection string")
	}

	resolvedPassword := postgresPassword
	if hasPostgresPasswordFile {
		filePassword, err := readPasswordFile(postgresPasswordFile)
		if err != nil {
			return "", "", "", "", err
		}
		resolvedPassword = filePassword
	}

	return DBBackendPostgres, "", postgresDSN, resolvedPassword, nil
}

func readPasswordFile(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		// Unwrap os.PathError so the file path is never included in error messages or logs.
		var pathErr *os.PathError
		if errors.As(err, &pathErr) && pathErr.Err != nil {
			return "", fmt.Errorf("failed to read FSPLIT_POSTGRES_PASSWORD_FILE: %w", pathErr.Err)
		}
		return "", errors.New("failed to read FSPLIT_POSTGRES_PASSWORD_FILE")
	}

	password := trimTrailingNewlines(string(data))
	if password == "" {
		return "", errors.New("invalid FSPLIT_POSTGRES_PASSWORD_FILE: file is empty")
	}
	return password, nil
}

func trimTrailingNewlines(s string) string {
	for {
		if strings.HasSuffix(s, "\r\n") {
			s = strings.TrimSuffix(s, "\r\n")
		} else if strings.HasSuffix(s, "\n") {
			s = strings.TrimSuffix(s, "\n")
		} else {
			break
		}
	}
	return s
}

func postgresDSNContainsPassword(dsn string) (bool, error) {
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		u, err := url.Parse(dsn)
		if err != nil {
			return false, errors.New("invalid postgres uri")
		}
		if u.User != nil {
			if _, hasPassword := u.User.Password(); hasPassword {
				return true, nil
			}
		}
		if u.RawQuery != "" {
			q, err := url.ParseQuery(u.RawQuery)
			if err != nil {
				return false, errors.New("invalid postgres uri query")
			}
			if q.Has("password") {
				return true, nil
			}
		}
		return false, nil
	}

	return libpqDSNContainsPassword(dsn)
}

func libpqDSNContainsPassword(dsn string) (bool, error) {
	isSpace := func(b byte) bool {
		return b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '\f' || b == '\v'
	}

	foundPassword := false
	i := 0
	n := len(dsn)

	for i < n {
		for i < n && isSpace(dsn[i]) {
			i++
		}
		if i >= n {
			break
		}

		keyStart := i
		for i < n && !isSpace(dsn[i]) && dsn[i] != '=' {
			i++
		}
		key := dsn[keyStart:i]
		if key == "" {
			return false, errors.New("empty keyword")
		}

		for i < n && isSpace(dsn[i]) {
			i++
		}
		if i >= n || dsn[i] != '=' {
			return false, errors.New("expected '=' after keyword")
		}
		i++ // consume '='

		for i < n && isSpace(dsn[i]) {
			i++
		}

		if i < n && dsn[i] == '\'' {
			i++ // consume opening single quote
			closed := false
			for i < n {
				if dsn[i] == '\\' {
					i += 2
					if i > n {
						return false, errors.New("dangling escape in quoted value")
					}
					continue
				}
				if dsn[i] == '\'' {
					i++ // consume closing single quote
					closed = true
					break
				}
				i++
			}
			if !closed {
				return false, errors.New("unterminated quoted value")
			}
		} else {
			for i < n && !isSpace(dsn[i]) {
				if dsn[i] == '\\' {
					i += 2
					if i > n {
						return false, errors.New("dangling escape in value")
					}
					continue
				}
				i++
			}
		}

		if key == "password" {
			foundPassword = true
		}
	}

	return foundPassword, nil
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

func parseLogFormat(raw string) (LogFormat, error) {
	switch strings.ToLower(raw) {
	case string(LogFormatText):
		return LogFormatText, nil
	case string(LogFormatJSON):
		return LogFormatJSON, nil
	default:
		return "", fmt.Errorf("invalid FSPLIT_LOG_FORMAT %q: must be one of text, json", raw)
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

func parseOperatorURL(envName, trimmed string) (string, error) {
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > maxOperatorURLLength {
		return "", fmt.Errorf("invalid %s: exceeds maximum length of %d characters", envName, maxOperatorURLLength)
	}
	for _, r := range trimmed {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return "", fmt.Errorf("invalid %s: must not contain whitespace or control characters", envName)
		}
	}

	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid %s: %w", envName, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("invalid %s: scheme must be http or https", envName)
	}
	if parsed.Opaque != "" || parsed.Host == "" || parsed.Hostname() == "" {
		return "", fmt.Errorf("invalid %s: must be an absolute URL with a non-empty host", envName)
	}

	return trimmed, nil
}
