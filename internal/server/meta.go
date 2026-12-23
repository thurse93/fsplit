package server

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"
)

type announcementResponse struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type metaResponse struct {
	ProtocolVersion int                   `json:"protocolVersion"`
	Announcement    *announcementResponse `json:"announcement"`
}

func handleMeta(rawAnnouncement string) http.HandlerFunc {
	trimmed := strings.TrimSpace(rawAnnouncement)

	var announcement *announcementResponse
	if trimmed != "" {
		sum := sha256.Sum256([]byte(trimmed))
		announcement = &announcementResponse{
			ID:   hex.EncodeToString(sum[:]),
			Text: trimmed,
		}
	}

	payload := metaResponse{
		ProtocolVersion: supportedProtocolVersion,
		Announcement:    announcement,
	}

	return func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, payload)
	}
}
