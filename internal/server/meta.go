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

type metaResponse struct {
	ProtocolVersion   int                   `json:"protocolVersion"`
	Announcement      *announcementResponse `json:"announcement"`
	PopularCurrencies []string              `json:"popularCurrencies"`
}

func handleMeta(rawAnnouncement string, popularCurrencies []string) http.HandlerFunc {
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
	}

	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, payload)
	}
}
