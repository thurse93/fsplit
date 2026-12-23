package server

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/thurse93/fsplit/internal/store"
)

const (
	maxRequestBodyBytes      = 256 << 10 // 256 KiB
	maxEventsPerPush         = 50
	minEventPayloadBytes     = 17       // Minimum 1 byte ciphertext + 16-byte AES-GCM auth tag
	maxEventPayloadBytes     = 16 << 10 // 16 KiB decoded ciphertext + auth tag
	defaultListEventsLimit   = 500
	maxListEventsLimit       = 500
	supportedProtocolVersion = 1

	groupIDBytes          = 16
	groupIDEncodedLen     = 22
	accessTokenBytes      = 32
	accessTokenEncodedLen = 43
	ivBytes               = 12
	ivEncodedLen          = 16
)

var (
	errTrailingJSON    = errors.New("request body must contain a single JSON object")
	errInvalidEvent    = errors.New("invalid event envelope")
	errPayloadTooLarge = errors.New("event payload exceeds 16 KiB limit")
)

type incomingEventRequest struct {
	EventID string `json:"eventId"`
	V       int    `json:"v"`
	IV      string `json:"iv"`
	Payload string `json:"payload"`
}

type createGroupRequest struct {
	GroupID string                 `json:"groupId"`
	Events  []incomingEventRequest `json:"events"`
}

type appendEventsRequest struct {
	Events []incomingEventRequest `json:"events"`
}

type acceptedEventResponse struct {
	EventID string `json:"eventId"`
	Seq     int64  `json:"seq"`
}

type createGroupResponse struct {
	GroupID  string                  `json:"groupId"`
	Accepted []acceptedEventResponse `json:"accepted"`
	LastSeq  int64                   `json:"lastSeq"`
}

type appendEventsResponse struct {
	Accepted []acceptedEventResponse `json:"accepted"`
	LastSeq  int64                   `json:"lastSeq"`
}

type eventResponse struct {
	Seq     int64  `json:"seq"`
	EventID string `json:"eventId"`
	V       int    `json:"v"`
	IV      string `json:"iv"`
	Payload string `json:"payload"`
}

type listEventsResponse struct {
	Events  []eventResponse `json:"events"`
	LastSeq int64           `json:"lastSeq"`
	HasMore bool            `json:"hasMore"`
}

func handleCreateGroup(st store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenHash, ok := extractAccessTokenHash(r)
		if !ok {
			writeError(w, http.StatusUnauthorized, "unauthorized", "Missing or invalid authorization token.")
			return
		}
		if !hasJSONContentType(r) {
			writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type must be application/json.")
			return
		}
		if st == nil {
			writeError(w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		var req createGroupRequest
		if err := decodeJSONBody(w, r, &req); err != nil {
			writeDecodeError(w, err)
			return
		}

		if !isValidGroupID(req.GroupID) {
			writeError(w, http.StatusBadRequest, "invalid_request", "Invalid groupId.")
			return
		}

		events, err := validateIncomingEvents(req.Events)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		res, err := st.CreateGroup(r.Context(), req.GroupID, tokenHash, events)
		if err != nil {
			if errors.Is(err, store.ErrGroupConflict) {
				writeError(w, http.StatusConflict, "group_conflict", "Group already exists with conflicting credentials or initial event.")
				return
			}
			slog.Default().Error("failed to create group", "error", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error.")
			return
		}

		status := http.StatusOK
		if res.Created {
			status = http.StatusCreated
		}

		writeJSON(w, status, createGroupResponse{
			GroupID:  req.GroupID,
			Accepted: toAcceptedResponses(res.Accepted),
			LastSeq:  res.LastSeq,
		})
	}
}

func handleListEvents(st store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenHash, ok := extractAccessTokenHash(r)
		if !ok {
			writeError(w, http.StatusUnauthorized, "unauthorized", "Missing or invalid authorization token.")
			return
		}
		if st == nil {
			writeError(w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		groupID := r.PathValue("groupId")
		if !isValidGroupID(groupID) {
			writeError(w, http.StatusBadRequest, "invalid_request", "Invalid groupId.")
			return
		}

		afterSeq, limit, err := parseListEventsQuery(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		res, err := st.ListEvents(r.Context(), groupID, tokenHash, afterSeq, limit)
		if err != nil {
			if errors.Is(err, store.ErrGroupNotFound) {
				writeError(w, http.StatusNotFound, "group_not_found", "Group does not exist or has expired.")
				return
			}
			slog.Default().Error("failed to list events", "error", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error.")
			return
		}

		writeJSON(w, http.StatusOK, listEventsResponse{
			Events:  toEventResponses(res.Events),
			LastSeq: res.LastSeq,
			HasMore: res.HasMore,
		})
	}
}

func handleAppendEvents(st store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenHash, ok := extractAccessTokenHash(r)
		if !ok {
			writeError(w, http.StatusUnauthorized, "unauthorized", "Missing or invalid authorization token.")
			return
		}
		if !hasJSONContentType(r) {
			writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type must be application/json.")
			return
		}
		if st == nil {
			writeError(w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		groupID := r.PathValue("groupId")
		if !isValidGroupID(groupID) {
			writeError(w, http.StatusBadRequest, "invalid_request", "Invalid groupId.")
			return
		}

		var req appendEventsRequest
		if err := decodeJSONBody(w, r, &req); err != nil {
			writeDecodeError(w, err)
			return
		}

		events, err := validateIncomingEvents(req.Events)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		res, err := st.AppendEvents(r.Context(), groupID, tokenHash, events)
		if err != nil {
			if errors.Is(err, store.ErrGroupNotFound) {
				writeError(w, http.StatusNotFound, "group_not_found", "Group does not exist or has expired.")
				return
			}
			slog.Default().Error("failed to append events", "error", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error.")
			return
		}

		writeJSON(w, http.StatusOK, appendEventsResponse{
			Accepted: toAcceptedResponses(res.Accepted),
			LastSeq:  res.LastSeq,
		})
	}
}

func extractAccessTokenHash(r *http.Request) ([]byte, bool) {
	vals := r.Header.Values("Authorization")
	if len(vals) != 1 {
		return nil, false
	}

	scheme, token, ok := strings.Cut(vals[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return nil, false
	}
	if !isValidAccessToken(token) {
		return nil, false
	}

	// Hash the UTF-8 bytes of the Base64URL token string as specified in docs/protocol.md.
	sum := sha256.Sum256([]byte(token))
	return sum[:], true
}

func hasJSONContentType(r *http.Request) bool {
	ct := r.Header.Get("Content-Type")
	if ct == "" {
		return false
	}
	mediaType, params, err := mime.ParseMediaType(ct)
	if err != nil || !strings.EqualFold(mediaType, "application/json") {
		return false
	}
	if charset, ok := params["charset"]; ok && !strings.EqualFold(charset, "utf-8") {
		return false
	}
	return true
}

func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)

	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()

	if err := dec.Decode(dst); err != nil {
		return err
	}

	// Reject any trailing tokens after the primary JSON object.
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		if err == nil {
			return errTrailingJSON
		}
		return err
	}

	return nil
}

func writeDecodeError(w http.ResponseWriter, err error) {
	var maxBytesErr *http.MaxBytesError
	if errors.As(err, &maxBytesErr) {
		writeError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Request body exceeds maximum size of 256 KiB.")
		return
	}
	writeError(w, http.StatusBadRequest, "invalid_request", "Malformed JSON request body.")
}

func parseListEventsQuery(r *http.Request) (int64, int, error) {
	q := r.URL.Query()

	var afterSeq int64
	if vals, ok := q["after"]; ok {
		if len(vals) != 1 {
			return 0, 0, errors.New("Query parameter 'after' must be specified at most once.")
		}
		parsed, err := strconv.ParseInt(vals[0], 10, 64)
		if err != nil || parsed < 0 {
			return 0, 0, errors.New("Query parameter 'after' must be an integer >= 0.")
		}
		afterSeq = parsed
	}

	limit := defaultListEventsLimit
	if vals, ok := q["limit"]; ok {
		if len(vals) != 1 {
			return 0, 0, errors.New("Query parameter 'limit' must be specified at most once.")
		}
		parsed, err := strconv.Atoi(vals[0])
		if err != nil || parsed < 1 || parsed > maxListEventsLimit {
			return 0, 0, errors.New("Query parameter 'limit' must be an integer between 1 and 500.")
		}
		limit = parsed
	}

	return afterSeq, limit, nil
}

func validateIncomingEvents(in []incomingEventRequest) ([]store.NewEvent, error) {
	if len(in) < 1 || len(in) > maxEventsPerPush {
		return nil, errors.New("events must contain between 1 and 50 items.")
	}

	out := make([]store.NewEvent, 0, len(in))
	for _, ev := range in {
		if !isValidUUIDv4(ev.EventID) {
			return nil, errors.New("Invalid eventId: expected lowercase UUIDv4.")
		}
		if ev.V != supportedProtocolVersion {
			return nil, errors.New("Unsupported event protocol version.")
		}
		if !isValidIV(ev.IV) {
			return nil, errors.New("Invalid iv: expected 12 bytes encoded as 16-character Base64URL.")
		}
		if err := validatePayload(ev.Payload); err != nil {
			return nil, err
		}

		out = append(out, store.NewEvent{
			EventID:         ev.EventID,
			ProtocolVersion: ev.V,
			IV:              ev.IV,
			Payload:         ev.Payload,
		})
	}

	return out, nil
}

func isValidGroupID(s string) bool {
	if len(s) != groupIDEncodedLen {
		return false
	}
	decoded, ok := decodeStrictBase64URL(s)
	return ok && len(decoded) == groupIDBytes
}

func isValidAccessToken(s string) bool {
	if len(s) != accessTokenEncodedLen {
		return false
	}
	decoded, ok := decodeStrictBase64URL(s)
	return ok && len(decoded) == accessTokenBytes
}

func isValidIV(s string) bool {
	if len(s) != ivEncodedLen {
		return false
	}
	decoded, ok := decodeStrictBase64URL(s)
	return ok && len(decoded) == ivBytes
}

func validatePayload(s string) error {
	minEncoded := base64.RawURLEncoding.EncodedLen(minEventPayloadBytes)
	maxEncoded := base64.RawURLEncoding.EncodedLen(maxEventPayloadBytes)

	if len(s) < minEncoded {
		return errInvalidEvent
	}
	if len(s) > maxEncoded {
		return errPayloadTooLarge
	}

	decoded, ok := decodeStrictBase64URL(s)
	if !ok {
		return errInvalidEvent
	}
	if len(decoded) < minEventPayloadBytes {
		return errInvalidEvent
	}
	if len(decoded) > maxEventPayloadBytes {
		return errPayloadTooLarge
	}
	return nil
}

func decodeStrictBase64URL(s string) ([]byte, bool) {
	if len(s) == 0 {
		return nil, false
	}
	// Reject any characters outside RFC 4648 §5 Base64URL without padding, including CR/LF.
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
			return nil, false
		}
	}
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(s)
	if err != nil {
		return nil, false
	}
	return decoded, true
}

func isValidUUIDv4(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch i {
		case 8, 13, 18, 23:
			if c != '-' {
				return false
			}
		case 14:
			if c != '4' {
				return false
			}
		case 19:
			if c != '8' && c != '9' && c != 'a' && c != 'b' {
				return false
			}
		default:
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
				return false
			}
		}
	}
	return true
}

func toAcceptedResponses(in []store.AcceptedEvent) []acceptedEventResponse {
	out := make([]acceptedEventResponse, 0, len(in))
	for _, item := range in {
		out = append(out, acceptedEventResponse{
			EventID: item.EventID,
			Seq:     item.Seq,
		})
	}
	return out
}

func toEventResponses(in []store.Event) []eventResponse {
	out := make([]eventResponse, 0, len(in))
	for _, ev := range in {
		out = append(out, eventResponse{
			Seq:     ev.Seq,
			EventID: ev.EventID,
			V:       ev.ProtocolVersion,
			IV:      ev.IV,
			Payload: ev.Payload,
		})
	}
	return out
}
