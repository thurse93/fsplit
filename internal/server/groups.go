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
	maxRequestBodyBytes      = 128 << 10 // 128 KiB
	maxEventsPerPush         = 40
	minEventPayloadBytes     = 17      // Minimum 1 byte ciphertext + 16-byte AES-GCM auth tag
	maxEventPayloadBytes     = 8 << 10 // 8 KiB decoded ciphertext + auth tag
	defaultListEventsLimit   = 200
	maxListEventsLimit       = 200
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
	errPayloadTooLarge = errors.New("event payload exceeds 8 KiB limit")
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
	Events        []incomingEventRequest `json:"events"`
	KnownPosition *knownPositionRequest  `json:"knownPosition,omitempty"`
}

type knownPositionRequest struct {
	Seq     int64  `json:"seq"`
	SeqMark string `json:"seqMark,omitempty"`
}

type acceptedEventResponse struct {
	EventID string `json:"eventId"`
	Seq     int64  `json:"seq"`
	SeqMark string `json:"seqMark"`
}

type createGroupResponse struct {
	GroupID        string                  `json:"groupId"`
	Accepted       []acceptedEventResponse `json:"accepted"`
	LastSeq        int64                   `json:"lastSeq"`
	LastActivityAt int64                   `json:"lastActivityAt"`
	LimitReached   bool                    `json:"limitReached"`
}

type appendEventsResponse struct {
	Accepted       []acceptedEventResponse `json:"accepted"`
	LastSeq        int64                   `json:"lastSeq"`
	LastActivityAt int64                   `json:"lastActivityAt"`
	LimitReached   bool                    `json:"limitReached"`
}

type eventResponse struct {
	Seq     int64  `json:"seq"`
	EventID string `json:"eventId"`
	SeqMark string `json:"seqMark"`
	V       int    `json:"v"`
	IV      string `json:"iv"`
	Payload string `json:"payload"`
}

type listEventsResponse struct {
	Events         []eventResponse `json:"events"`
	LastSeq        int64           `json:"lastSeq"`
	LastActivityAt int64           `json:"lastActivityAt"`
	HasMore        bool            `json:"hasMore"`
	LimitReached   bool            `json:"limitReached"`
}

type rejectReasonError struct {
	reason string
	err    error
}

func (e *rejectReasonError) Error() string {
	return e.err.Error()
}

func (e *rejectReasonError) Unwrap() error {
	return e.err
}

func withRejectReason(reason string, err error) error {
	return &rejectReasonError{
		reason: reason,
		err:    err,
	}
}

func rejectReasonFromError(err error, fallback string) string {
	var re *rejectReasonError
	if errors.As(err, &re) && re.reason != "" {
		return re.reason
	}
	return fallback
}

func handleCreateGroup(st store.Store, logger *slog.Logger, tagger *groupTagger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenHash, ok := extractAccessTokenHash(r)
		if !ok {
			setRequestRejectReason(r, "invalid_authorization")
			writeErrorWithLogger(logger, w, http.StatusUnauthorized, "unauthorized", "Missing or invalid authorization token.")
			return
		}
		if !hasJSONContentType(r) {
			setRequestRejectReason(r, "unsupported_media_type")
			writeErrorWithLogger(logger, w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type must be application/json.")
			return
		}
		if st == nil {
			logger.Error("storage unavailable", "route", routePattern(r))
			writeErrorWithLogger(logger, w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		var req createGroupRequest
		if err := decodeJSONBody(w, r, &req); err != nil {
			writeDecodeErrorWithLogger(logger, w, r, err)
			return
		}

		if !isValidGroupID(req.GroupID) {
			setRequestRejectReason(r, "invalid_group_id")
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", "Invalid groupId.")
			return
		}

		var groupTag string
		if logger.Enabled(r.Context(), slog.LevelDebug) {
			groupTag = tagger.tag(req.GroupID)
			setRequestGroupTag(r, groupTag)
		}

		events, err := validateIncomingEvents(req.Events)
		if err != nil {
			setRequestRejectReason(r, rejectReasonFromError(err, "invalid_events"))
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		res, err := st.CreateGroup(r.Context(), req.GroupID, tokenHash, events)
		if err != nil {
			if errors.Is(err, store.ErrGroupConflict) {
				setRequestRejectReason(r, "group_conflict")
				writeErrorWithLogger(logger, w, http.StatusConflict, "group_conflict", "Group already exists with conflicting credentials or initial event.")
				return
			}
			if errors.Is(err, store.ErrGroupEventLimitReached) {
				setRequestRejectReason(r, "group_event_limit_reached")
				writeErrorWithLogger(logger, w, http.StatusConflict, "group_event_limit_reached", "Group has reached the maximum number of events.")
				return
			}
			logger.Error("failed to create group", "error", err)
			writeErrorWithLogger(logger, w, http.StatusInternalServerError, "internal_error", "Internal server error.")
			return
		}

		if logger.Enabled(r.Context(), slog.LevelDebug) {
			logger.Debug("group created",
				"groupTag", groupTag,
				"created", res.Created,
				"incoming", len(events),
				"accepted", len(res.Accepted),
				"lastSeq", res.LastSeq,
			)
		}

		status := http.StatusOK
		if res.Created {
			status = http.StatusCreated
		}

		writeJSONWithLogger(logger, w, status, createGroupResponse{
			GroupID:        req.GroupID,
			Accepted:       toAcceptedResponses(res.Accepted),
			LastSeq:        res.LastSeq,
			LastActivityAt: res.LastActivityAt,
			LimitReached:   res.LimitReached,
		})
	}
}

func handleListEvents(st store.Store, logger *slog.Logger, tagger *groupTagger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenHash, ok := extractAccessTokenHash(r)
		if !ok {
			setRequestRejectReason(r, "invalid_authorization")
			writeErrorWithLogger(logger, w, http.StatusUnauthorized, "unauthorized", "Missing or invalid authorization token.")
			return
		}
		if st == nil {
			logger.Error("storage unavailable", "route", routePattern(r))
			writeErrorWithLogger(logger, w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		groupID := r.PathValue("groupId")
		if !isValidGroupID(groupID) {
			setRequestRejectReason(r, "invalid_group_id")
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", "Invalid groupId.")
			return
		}

		var groupTag string
		if logger.Enabled(r.Context(), slog.LevelDebug) {
			groupTag = tagger.tag(groupID)
			setRequestGroupTag(r, groupTag)
		}

		afterSeq, limit, knownPosition, err := parseListEventsQuery(r)
		if err != nil {
			setRequestRejectReason(r, rejectReasonFromError(err, "invalid_query"))
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		res, err := st.ListEvents(r.Context(), groupID, tokenHash, afterSeq, limit, knownPosition)
		if err != nil {
			if errors.Is(err, store.ErrGroupNotFound) {
				setRequestRejectReason(r, "group_not_found")
				writeErrorWithLogger(logger, w, http.StatusNotFound, "group_not_found", "Group does not exist or has expired.")
				return
			}
			if errors.Is(err, store.ErrHistoryConflict) {
				setRequestRejectReason(r, "history_conflict")
				writeErrorWithLogger(logger, w, http.StatusConflict, "history_conflict", "The known event position does not match the current group history.")
				return
			}
			logger.Error("failed to list events", "error", err)
			writeErrorWithLogger(logger, w, http.StatusInternalServerError, "internal_error", "Internal server error.")
			return
		}

		if logger.Enabled(r.Context(), slog.LevelDebug) {
			logger.Debug("group events listed",
				"groupTag", groupTag,
				"after", afterSeq,
				"returned", len(res.Events),
				"lastSeq", res.LastSeq,
				"hasMore", res.HasMore,
				"limitReached", res.LimitReached,
			)
		}

		writeJSONWithLogger(logger, w, http.StatusOK, listEventsResponse{
			Events:         toEventResponses(res.Events),
			LastSeq:        res.LastSeq,
			LastActivityAt: res.LastActivityAt,
			HasMore:        res.HasMore,
			LimitReached:   res.LimitReached,
		})
	}
}

func handleAppendEvents(st store.Store, logger *slog.Logger, tagger *groupTagger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tokenHash, ok := extractAccessTokenHash(r)
		if !ok {
			setRequestRejectReason(r, "invalid_authorization")
			writeErrorWithLogger(logger, w, http.StatusUnauthorized, "unauthorized", "Missing or invalid authorization token.")
			return
		}
		if !hasJSONContentType(r) {
			setRequestRejectReason(r, "unsupported_media_type")
			writeErrorWithLogger(logger, w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type must be application/json.")
			return
		}
		if st == nil {
			logger.Error("storage unavailable", "route", routePattern(r))
			writeErrorWithLogger(logger, w, http.StatusServiceUnavailable, "service_unavailable", "Storage unavailable.")
			return
		}

		groupID := r.PathValue("groupId")
		if !isValidGroupID(groupID) {
			setRequestRejectReason(r, "invalid_group_id")
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", "Invalid groupId.")
			return
		}

		var groupTag string
		if logger.Enabled(r.Context(), slog.LevelDebug) {
			groupTag = tagger.tag(groupID)
			setRequestGroupTag(r, groupTag)
		}

		var req appendEventsRequest
		if err := decodeJSONBody(w, r, &req); err != nil {
			writeDecodeErrorWithLogger(logger, w, r, err)
			return
		}

		events, err := validateIncomingEvents(req.Events)
		if err != nil {
			setRequestRejectReason(r, rejectReasonFromError(err, "invalid_events"))
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		knownPosition, err := parseKnownPositionRequest(req.KnownPosition)
		if err != nil {
			setRequestRejectReason(r, rejectReasonFromError(err, "invalid_known_position"))
			writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}

		res, err := st.AppendEvents(r.Context(), groupID, tokenHash, events, knownPosition)
		if err != nil {
			if errors.Is(err, store.ErrGroupNotFound) {
				setRequestRejectReason(r, "group_not_found")
				writeErrorWithLogger(logger, w, http.StatusNotFound, "group_not_found", "Group does not exist or has expired.")
				return
			}
			if errors.Is(err, store.ErrGroupEventLimitReached) {
				setRequestRejectReason(r, "group_event_limit_reached")
				writeErrorWithLogger(logger, w, http.StatusConflict, "group_event_limit_reached", "Group has reached the maximum number of events.")
				return
			}
			if errors.Is(err, store.ErrHistoryConflict) {
				setRequestRejectReason(r, "history_conflict")
				writeErrorWithLogger(logger, w, http.StatusConflict, "history_conflict", "The known event position does not match the current group history.")
				return
			}
			logger.Error("failed to append events", "error", err)
			writeErrorWithLogger(logger, w, http.StatusInternalServerError, "internal_error", "Internal server error.")
			return
		}

		if logger.Enabled(r.Context(), slog.LevelDebug) {
			logger.Debug("group events appended",
				"groupTag", groupTag,
				"incoming", len(events),
				"accepted", len(res.Accepted),
				"lastSeq", res.LastSeq,
			)
		}

		writeJSONWithLogger(logger, w, http.StatusOK, appendEventsResponse{
			Accepted:       toAcceptedResponses(res.Accepted),
			LastSeq:        res.LastSeq,
			LastActivityAt: res.LastActivityAt,
			LimitReached:   res.LimitReached,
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

func writeDecodeErrorWithLogger(logger *slog.Logger, w http.ResponseWriter, r *http.Request, err error) {
	var maxBytesErr *http.MaxBytesError
	if errors.As(err, &maxBytesErr) {
		setRequestRejectReason(r, "request_body_too_large")
		writeErrorWithLogger(logger, w, http.StatusRequestEntityTooLarge, "payload_too_large", "Request body exceeds maximum size of 128 KiB.")
		return
	}
	setRequestRejectReason(r, "malformed_json")
	writeErrorWithLogger(logger, w, http.StatusBadRequest, "invalid_request", "Malformed JSON request body.")
}

func parseListEventsQuery(r *http.Request) (int64, int, store.KnownPosition, error) {
	q := r.URL.Query()

	var afterSeq int64
	if vals, ok := q["after"]; ok {
		if len(vals) != 1 {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_after", errors.New("Query parameter 'after' must be specified at most once."))
		}
		parsed, err := strconv.ParseInt(vals[0], 10, 64)
		if err != nil || parsed < 0 {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_after", errors.New("Query parameter 'after' must be an integer >= 0."))
		}
		afterSeq = parsed
	}

	limit := defaultListEventsLimit
	if vals, ok := q["limit"]; ok {
		if len(vals) != 1 {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_limit", errors.New("Query parameter 'limit' must be specified at most once."))
		}
		parsed, err := strconv.Atoi(vals[0])
		if err != nil || parsed < 1 || parsed > maxListEventsLimit {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_limit", errors.New("Query parameter 'limit' must be an integer between 1 and 200."))
		}
		limit = parsed
	}

	knownSeq := int64(0)
	if vals, ok := q["knownSeq"]; ok {
		if len(vals) != 1 {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_known_position", errors.New("Query parameter 'knownSeq' must be specified at most once."))
		}
		parsed, err := strconv.ParseInt(vals[0], 10, 64)
		if err != nil || parsed < 0 {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_known_position", errors.New("Query parameter 'knownSeq' must be an integer >= 0."))
		}
		knownSeq = parsed
	}

	var knownSeqMark string
	if vals, ok := q["knownSeqMark"]; ok {
		if len(vals) != 1 {
			return 0, 0, store.KnownPosition{}, withRejectReason("invalid_query_known_position", errors.New("Query parameter 'knownSeqMark' must be specified at most once."))
		}
		knownSeqMark = vals[0]
	}
	knownPosition, err := parseKnownPosition(knownSeq, knownSeqMark)
	if err != nil {
		return 0, 0, store.KnownPosition{}, err
	}

	return afterSeq, limit, knownPosition, nil
}

func parseKnownPositionRequest(request *knownPositionRequest) (store.KnownPosition, error) {
	if request == nil {
		return store.KnownPosition{}, nil
	}
	return parseKnownPosition(request.Seq, request.SeqMark)
}

func parseKnownPosition(seq int64, encodedSeqMark string) (store.KnownPosition, error) {
	if seq < 0 {
		return store.KnownPosition{}, withRejectReason("invalid_known_position", errors.New("Known position sequence must be an integer >= 0."))
	}
	if seq == 0 {
		if encodedSeqMark != "" {
			return store.KnownPosition{}, withRejectReason("invalid_known_position", errors.New("Position zero must not have a mark."))
		}
		return store.KnownPosition{}, nil
	}
	if len(encodedSeqMark) != base64.RawURLEncoding.EncodedLen(store.SeqMarkBytes) {
		return store.KnownPosition{}, withRejectReason("invalid_known_position", errors.New("Known seqMark must encode exactly 16 bytes."))
	}
	seqMark, ok := decodeStrictBase64URL(encodedSeqMark)
	if !ok || len(seqMark) != store.SeqMarkBytes {
		return store.KnownPosition{}, withRejectReason("invalid_known_position", errors.New("Known seqMark must encode exactly 16 bytes."))
	}
	return store.KnownPosition{Seq: seq, SeqMark: seqMark}, nil
}

func validateIncomingEvents(in []incomingEventRequest) ([]store.NewEvent, error) {
	if len(in) < 1 || len(in) > maxEventsPerPush {
		return nil, withRejectReason("invalid_events_count", errors.New("events must contain between 1 and 40 items."))
	}

	out := make([]store.NewEvent, 0, len(in))
	for _, ev := range in {
		if !isValidUUIDv4(ev.EventID) {
			return nil, withRejectReason("invalid_event_id", errors.New("Invalid eventId: expected lowercase UUIDv4."))
		}
		if ev.V != supportedProtocolVersion {
			return nil, withRejectReason("unsupported_protocol_version", errors.New("Unsupported event protocol version."))
		}
		iv, ok := decodeIV(ev.IV)
		if !ok {
			return nil, withRejectReason("invalid_iv", errors.New("Invalid iv: expected 12 bytes encoded as 16-character Base64URL."))
		}
		payload, err := decodePayload(ev.Payload)
		if err != nil {
			if errors.Is(err, errPayloadTooLarge) {
				return nil, withRejectReason("event_payload_too_large", err)
			}
			return nil, withRejectReason("invalid_event_payload", err)
		}

		out = append(out, store.NewEvent{
			EventID:         ev.EventID,
			ProtocolVersion: ev.V,
			IV:              iv,
			Payload:         payload,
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

func decodeIV(s string) ([]byte, bool) {
	if len(s) != ivEncodedLen {
		return nil, false
	}
	decoded, ok := decodeStrictBase64URL(s)
	if !ok || len(decoded) != ivBytes {
		return nil, false
	}
	return decoded, true
}

func decodePayload(s string) ([]byte, error) {
	minEncoded := base64.RawURLEncoding.EncodedLen(minEventPayloadBytes)
	maxEncoded := base64.RawURLEncoding.EncodedLen(maxEventPayloadBytes)

	if len(s) < minEncoded {
		return nil, errInvalidEvent
	}
	if len(s) > maxEncoded {
		return nil, errPayloadTooLarge
	}

	decoded, ok := decodeStrictBase64URL(s)
	if !ok {
		return nil, errInvalidEvent
	}
	if len(decoded) < minEventPayloadBytes {
		return nil, errInvalidEvent
	}
	if len(decoded) > maxEventPayloadBytes {
		return nil, errPayloadTooLarge
	}
	return decoded, nil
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
			SeqMark: base64.RawURLEncoding.EncodeToString(item.SeqMark),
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
			SeqMark: base64.RawURLEncoding.EncodeToString(ev.SeqMark),
			V:       ev.ProtocolVersion,
			IV:      base64.RawURLEncoding.EncodeToString(ev.IV),
			Payload: base64.RawURLEncoding.EncodeToString(ev.Payload),
		})
	}
	return out
}
