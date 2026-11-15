package httpapi

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

// Error codes (the ErrorCode enum of the contract).
const (
	CodeUnauthenticated            = "unauthenticated"
	CodeForbiddenOrMissing         = "forbidden_or_missing"
	CodeNoteDeleted                = "note_deleted"
	CodeNotePurged                 = "note_purged"
	CodeIDUnavailable              = "id_unavailable"
	CodeIdempotencyMismatch        = "idempotency_mismatch"
	CodeValidationFailed           = "validation_failed"
	CodeRateLimited                = "rate_limited"
	CodeUpgradeRequired            = "upgrade_required"
	CodePayloadTooLarge            = "payload_too_large"
	CodeInternal                   = "internal"
	CodeConflict                   = "conflict"
	CodeCurrentPasswordWrong       = "current_password_wrong"
	CodeFolderCycle                = "folder_cycle"
	CodeFolderUnavailable          = "folder_unavailable"
	CodeFolderPurged               = "folder_purged"
	ctxRequestID                   = "request_id"
	ctxUserID                      = "user_id"
	headerRequestID                = "X-Request-Id"
	maxBodyBytes             int64 = 1 << 20
)

// APIError is an error that maps to an HTTP status and a contract error code.
type APIError struct {
	Status          int
	Code            string
	Message         string
	RecoveredNoteID string
	MinVersion      string
	RetryAfter      int
}

func (e *APIError) Error() string { return e.Code + ": " + e.Message }

// ErrValidation is a 400 validation_failed.
func ErrValidation(message string) *APIError {
	return &APIError{Status: http.StatusBadRequest, Code: CodeValidationFailed, Message: message}
}

// ErrUnauthenticated is a 401 unauthenticated with a fixed message.
func ErrUnauthenticated() *APIError {
	return &APIError{Status: http.StatusUnauthorized, Code: CodeUnauthenticated, Message: "Sign in again."}
}

// ErrNotFound is the single answer for a note that is not yours or does not exist.
func ErrNotFound() *APIError {
	return &APIError{Status: http.StatusNotFound, Code: CodeForbiddenOrMissing, Message: "Not found."}
}

// / ErrRateLimited is a 429. Retry-After is always sent, at least one second.
func ErrRateLimited(retryAfterSeconds int) *APIError {
	if retryAfterSeconds < 1 {
		retryAfterSeconds = 1
	}
	return &APIError{Status: http.StatusTooManyRequests, Code: CodeRateLimited, Message: "Too many attempts. Try again later.", RetryAfter: retryAfterSeconds}
}

// ErrConflict is a 409 conflict: the request is valid but cannot be applied to the current state.
func ErrConflict(message string) *APIError {
	return &APIError{Status: http.StatusConflict, Code: CodeConflict, Message: message}
}

// ErrInternal never carries detail.
func ErrInternal() *APIError {
	return &APIError{Status: http.StatusInternalServerError, Code: CodeInternal, Message: "Something went wrong."}
}

type errorBody struct {
	Error errorDetail `json:"error"`
}

type errorDetail struct {
	Code            string `json:"code"`
	Message         string `json:"message"`
	RequestID       string `json:"request_id"`
	RecoveredNoteID string `json:"recovered_note_id,omitempty"`
	MinVersion      string `json:"min_version,omitempty"`
}

// Fail aborts the request with err in the standard error shape.
func Fail(c *gin.Context, err *APIError) {
	if err.RetryAfter > 0 {
		c.Header("Retry-After", strconv.Itoa(err.RetryAfter))
	}
	if err.Status == http.StatusUnauthorized {
		c.Header("WWW-Authenticate", "Bearer")
	}
	c.AbortWithStatusJSON(err.Status, errorBody{Error: errorDetail{
		Code: err.Code, Message: err.Message, RequestID: c.GetString(ctxRequestID),
		RecoveredNoteID: err.RecoveredNoteID, MinVersion: err.MinVersion,
	}})
}
