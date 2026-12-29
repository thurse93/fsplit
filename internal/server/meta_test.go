package server_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/thurse93/fsplit/internal/config"
	"github.com/thurse93/fsplit/internal/server"
)

type metaPayload struct {
	ProtocolVersion int `json:"protocolVersion"`
	Announcement    *struct {
		ID   string `json:"id"`
		Text string `json:"text"`
	} `json:"announcement"`
	PopularCurrencies []string `json:"popularCurrencies"`
	Limits            struct {
		GroupTTLDays   *int `json:"groupTtlDays"`
		GroupMaxEvents *int `json:"groupMaxEvents"`
	} `json:"limits"`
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
	wantCurrencies := config.DefaultPopularCurrencies()
	if !slices.Equal(body.PopularCurrencies, wantCurrencies) {
		t.Fatalf("popularCurrencies = %v, want %v", body.PopularCurrencies, wantCurrencies)
	}
	if body.Limits.GroupTTLDays == nil || *body.Limits.GroupTTLDays != config.DefaultGroupTTLDays {
		t.Fatalf("limits.groupTtlDays = %v, want %d", body.Limits.GroupTTLDays, config.DefaultGroupTTLDays)
	}
	if body.Limits.GroupMaxEvents == nil || *body.Limits.GroupMaxEvents != config.DefaultGroupMaxEvents {
		t.Fatalf("limits.groupMaxEvents = %v, want %d", body.Limits.GroupMaxEvents, config.DefaultGroupMaxEvents)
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

func TestMetaLegalURLs(t *testing.T) {
	t.Run("unset legal urls serialize as explicit nulls", func(t *testing.T) {
		h := server.New(fstest.MapFS{}, nil)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}

		var raw map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatalf("decode json: %v", err)
		}

		legal, ok := raw["legal"].(map[string]any)
		if !ok {
			t.Fatalf("expected legal object, got %#v", raw["legal"])
		}
		if v, exists := legal["privacyUrl"]; !exists || v != nil {
			t.Fatalf("expected privacyUrl=null, got exists=%v val=%#v", exists, v)
		}
		if v, exists := legal["imprintUrl"]; !exists || v != nil {
			t.Fatalf("expected imprintUrl=null, got exists=%v val=%#v", exists, v)
		}
	})

	t.Run("configured legal urls are trimmed and returned", func(t *testing.T) {
		h := server.New(
			fstest.MapFS{},
			nil,
			server.WithPrivacyURL("  https://legal.example.com/privacy  "),
			server.WithImprintURL("https://legal.example.com/imprint"),
		)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}

		var body struct {
			Legal struct {
				PrivacyURL *string `json:"privacyUrl"`
				ImprintURL *string `json:"imprintUrl"`
			} `json:"legal"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode json: %v", err)
		}
		if body.Legal.PrivacyURL == nil || *body.Legal.PrivacyURL != "https://legal.example.com/privacy" {
			t.Fatalf("unexpected privacyUrl: %#v", body.Legal.PrivacyURL)
		}
		if body.Legal.ImprintURL == nil || *body.Legal.ImprintURL != "https://legal.example.com/imprint" {
			t.Fatalf("unexpected imprintUrl: %#v", body.Legal.ImprintURL)
		}
	})
}

func TestMetaLimits(t *testing.T) {
	t.Run("configured positive limits are returned", func(t *testing.T) {
		h := server.New(
			fstest.MapFS{},
			nil,
			server.WithGroupTTLDays(90),
			server.WithGroupMaxEvents(2500),
		)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}

		var body metaPayload
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode json: %v", err)
		}
		if body.Limits.GroupTTLDays == nil || *body.Limits.GroupTTLDays != 90 {
			t.Fatalf("limits.groupTtlDays = %v, want 90", body.Limits.GroupTTLDays)
		}
		if body.Limits.GroupMaxEvents == nil || *body.Limits.GroupMaxEvents != 2500 {
			t.Fatalf("limits.groupMaxEvents = %v, want 2500", body.Limits.GroupMaxEvents)
		}
	})

	t.Run("zero limits serialize as explicit nulls", func(t *testing.T) {
		h := server.New(
			fstest.MapFS{},
			nil,
			server.WithGroupTTLDays(0),
			server.WithGroupMaxEvents(0),
		)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/meta", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}

		var raw map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatalf("decode json: %v", err)
		}

		limits, ok := raw["limits"].(map[string]any)
		if !ok {
			t.Fatalf("expected limits object, got %#v", raw["limits"])
		}
		if v, exists := limits["groupTtlDays"]; !exists || v != nil {
			t.Fatalf("expected groupTtlDays=null, got exists=%v val=%#v", exists, v)
		}
		if v, exists := limits["groupMaxEvents"]; !exists || v != nil {
			t.Fatalf("expected groupMaxEvents=null, got exists=%v val=%#v", exists, v)
		}
	})
}

func TestMetaWithPopularCurrencies(t *testing.T) {
	configured := []string{"CHF", "EUR", "USD"}
	h := server.New(testStaticFS(), &stubStore{}, server.WithPopularCurrencies(configured))

	// Mutate caller slice after construction to verify defensive cloning.
	configured[0] = "XXX"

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
	want := []string{"CHF", "EUR", "USD"}
	if !slices.Equal(body.PopularCurrencies, want) {
		t.Fatalf("popularCurrencies = %v, want %v", body.PopularCurrencies, want)
	}
}

func TestMetaEmptyPopularCurrenciesFallsBackToDefaults(t *testing.T) {
	for _, input := range [][]string{nil, {}} {
		h := server.New(testStaticFS(), &stubStore{}, server.WithPopularCurrencies(input))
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
		want := config.DefaultPopularCurrencies()
		if !slices.Equal(body.PopularCurrencies, want) {
			t.Fatalf("popularCurrencies = %v, want %v", body.PopularCurrencies, want)
		}
	}
}
