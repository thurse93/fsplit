package server

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"slices"
	"strings"

	"github.com/thurse93/fsplit/internal/config"
)

type announcementResponse struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type legalResponse struct {
	PrivacyURL *string `json:"privacyUrl"`
	ImprintURL *string `json:"imprintUrl"`
}

type limitsResponse struct {
	GroupTTLDays   *int `json:"groupTtlDays"`
	GroupMaxEvents *int `json:"groupMaxEvents"`
}

type metaResponse struct {
	ProtocolVersion   int                   `json:"protocolVersion"`
	Announcement      *announcementResponse `json:"announcement"`
	PopularCurrencies []string              `json:"popularCurrencies"`
	Legal             legalResponse         `json:"legal"`
	Limits            limitsResponse        `json:"limits"`
}

func optionalTrimmedString(raw string) *string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func optionalPositiveInt(v int) *int {
	if v <= 0 {
		return nil
	}
	val := v
	return &val
}

func handleMeta(
	rawAnnouncement string,
	popularCurrencies []string,
	rawPrivacyURL string,
	rawImprintURL string,
	groupTTLDays int,
	groupMaxEvents int,
) http.HandlerFunc {
	trimmed := strings.TrimSpace(rawAnnouncement)

	var announcement *announcementResponse
	if trimmed != "" {
		sum := sha256.Sum256([]byte(trimmed))
		announcement = &announcementResponse{
			ID:   hex.EncodeToString(sum[:]),
			Text: trimmed,
		}
	}

	currencies := slices.Clone(popularCurrencies)
	if len(currencies) == 0 {
		currencies = config.DefaultPopularCurrencies()
	}

	payload := metaResponse{
		ProtocolVersion:   supportedProtocolVersion,
		Announcement:      announcement,
		PopularCurrencies: currencies,
		Legal: legalResponse{
			PrivacyURL: optionalTrimmedString(rawPrivacyURL),
			ImprintURL: optionalTrimmedString(rawImprintURL),
		},
		Limits: limitsResponse{
			GroupTTLDays:   optionalPositiveInt(groupTTLDays),
			GroupMaxEvents: optionalPositiveInt(groupMaxEvents),
		},
	}

	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, payload)
	}
}
