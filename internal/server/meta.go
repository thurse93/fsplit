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

type metaResponse struct {
	ProtocolVersion   int                   `json:"protocolVersion"`
	Announcement      *announcementResponse `json:"announcement"`
	PopularCurrencies []string              `json:"popularCurrencies"`
	Legal             legalResponse         `json:"legal"`
}

func optionalTrimmedString(raw string) *string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func handleMeta(
	rawAnnouncement string,
	popularCurrencies []string,
	rawPrivacyURL string,
	rawImprintURL string,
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
	}

	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, payload)
	}
}
