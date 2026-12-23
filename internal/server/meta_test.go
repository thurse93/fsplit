package server_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/thurse93/fsplit/internal/server"
)

type metaPayload struct {
	ProtocolVersion int `json:"protocolVersion"`
	Announcement    *struct {
		ID   string `json:"id"`
		Text string `json:"text"`
	} `json:"announcement"`
}

func TestMetaWithoutAnnouncement(t *testing.T) {
	h := server.New(testStaticFS(), &stubStore{})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json; charset=utf-8" {
		t.Fatalf("Content-Type = %q, want application/json; charset=utf-8", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	if cors := rec.Header().Get("Access-Control-Allow-Origin"); cors != "" {
		t.Fatalf("unexpected CORS header: %q", cors)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
	}

	// Ensure announcement is explicitly serialized as JSON null rather than omitted.
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if string(raw["announcement"]) != "null" {
		t.Fatalf("raw announcement = %s, want null", string(raw["announcement"]))
	}

	var body metaPayload
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal meta payload: %v", err)
	}
	if body.ProtocolVersion != 1 {
		t.Fatalf("protocolVersion = %d, want 1", body.ProtocolVersion)
	}
	if body.Announcement != nil {
		t.Fatalf("announcement = %+v, want nil", body.Announcement)
	}
}

func TestMetaWhitespaceAnnouncementIsNull(t *testing.T) {
	h := server.New(testStaticFS(), &stubStore{}, server.WithAnnouncement("  \t\n  "))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}

	var body metaPayload
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal meta payload: %v", err)
	}
	if body.Announcement != nil {
		t.Fatalf("announcement = %+v, want nil", body.Announcement)
	}
}

func TestMetaWithAnnouncement(t *testing.T) {
	const trimmedText = "Wartung am **Sonntag 03:00 UTC**. Mehr unter [Status](https://status.example.org)."
	rawInput := "  " + trimmedText + " \n"

	h := server.New(testStaticFS(), &stubStore{}, server.WithAnnouncement(rawInput))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
	rec := httptest.NewRecorder()

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}

	var body metaPayload
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal meta payload: %v", err)
	}
	if body.ProtocolVersion != 1 {
		t.Fatalf("protocolVersion = %d, want 1", body.ProtocolVersion)
	}
	if body.Announcement == nil {
		t.Fatal("announcement = nil, want non-nil")
	}
	if body.Announcement.Text != trimmedText {
		t.Fatalf("announcement.text = %q, want %q", body.Announcement.Text, trimmedText)
	}

	sum := sha256.Sum256([]byte(trimmedText))
	wantID := hex.EncodeToString(sum[:])
	if body.Announcement.ID != wantID {
		t.Fatalf("announcement.id = %q, want %q", body.Announcement.ID, wantID)
	}
	if len(body.Announcement.ID) != 64 || body.Announcement.ID != strings.ToLower(body.Announcement.ID) {
		t.Fatalf("announcement.id = %q, want 64-char lowercase hex", body.Announcement.ID)
	}
}

func TestMetaAnnouncementHashStabilityAndChange(t *testing.T) {
	getID := func(text string) string {
		t.Helper()
		h := server.New(testStaticFS(), &stubStore{}, server.WithAnnouncement(text))
		req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		var body metaPayload
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if body.Announcement == nil {
			t.Fatalf("announcement = nil for %q", text)
		}
		return body.Announcement.ID
	}

	idA := getID("Planned maintenance")
	idATrimmed := getID("  Planned maintenance \n")
	idB := getID("Planned maintenance tomorrow")

	if idA != idATrimmed {
		t.Fatalf("hash changed across outer whitespace: %q != %q", idA, idATrimmed)
	}
	if idA == idB {
		t.Fatalf("hash did not change for different announcement text: %q", idA)
	}
}
