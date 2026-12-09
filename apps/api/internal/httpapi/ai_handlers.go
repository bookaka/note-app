package httpapi

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"

	"note/api/internal/ai"
)

// Error codes of the AI routes.
const (
	CodeAIDisabled        = "ai_disabled"
	CodeAIConsentRequired = "ai_consent_required"
	CodeAICapReached      = "ai_cap_reached"
	CodeAIUnavailable     = "ai_unavailable"
)

const (
	aiBodyLimit = 16 << 10
	aiChatLimit = 96 << 10 // 12 turns of up to 2000 characters, each up to 4 bytes
)

func (r *Router) registerAI() {
	r.Register(Spec{Method: http.MethodGet, Path: "/v1/ai", Permission: Authenticated, Handler: r.aiStatus})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/ai/consent", Permission: Authenticated, Handler: r.aiConsent, BodyLimit: aiBodyLimit})
	// The notes in a request are authorized one by one inside the service (Read); unreadable ones
	// are left out, never refused, so a caller learns nothing about them.
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/ai/summary", Permission: Authenticated, Handler: r.aiSummary, BodyLimit: aiBodyLimit})
	r.Register(Spec{Method: http.MethodPost, Path: "/v1/ai/ask", Permission: Authenticated, Handler: r.aiAsk, BodyLimit: aiBodyLimit})
	// The chat finds passages of the notes itself (the same search as /v1/recall, so only notes the
	// caller can read) and mounts only when that search does.
	if r.deps.Recall != nil {
		r.Register(Spec{Method: http.MethodPost, Path: "/v1/ai/chat", Permission: Authenticated, Handler: r.aiChat, BodyLimit: aiChatLimit})
	}
}

func (r *Router) aiError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, ai.ErrDisabled):
		Fail(c, &APIError{Status: http.StatusServiceUnavailable, Code: CodeAIDisabled, Message: "AI answers are not turned on for this server."})
	case errors.Is(err, ai.ErrConsentRequired):
		Fail(c, &APIError{Status: http.StatusForbidden, Code: CodeAIConsentRequired, Message: "Agree to the AI notice first."})
	case errors.Is(err, ai.ErrCapReached):
		Fail(c, &APIError{Status: http.StatusTooManyRequests, Code: CodeAICapReached, Message: "You have used today's AI answers. They reset at midnight UTC.", RetryAfter: 3600})
	case errors.Is(err, ai.ErrUnavailable):
		// The provider errors are written to name no key and no response text, so they can be logged:
		// they say what an operator needs ("the service answered 400", "the answer was not in the agreed form").
		r.deps.Logger.Warn("ai provider failed", "request_id", c.GetString(ctxRequestID), "error_type", fmt.Sprintf("%T", errors.Unwrap(err)), "error", err.Error())
		Fail(c, &APIError{Status: http.StatusServiceUnavailable, Code: CodeAIUnavailable, Message: "The AI service did not answer. Try again later."})
	case errors.Is(err, ai.ErrInvalid):
		Fail(c, ErrValidation("Send a question of at most 1000 characters and 1 to 8 note ids."))
	case errors.Is(err, ai.ErrNoNotes):
		Fail(c, ErrNotFound())
	default:
		r.noteError(c, err)
	}
}

func (r *Router) aiStatus(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	st, err := r.deps.AI.Status(c.Request.Context(), scope)
	if err != nil {
		r.aiError(c, err)
		return
	}
	c.JSON(http.StatusOK, st)
}

type aiConsentRequest struct {
	Version int `json:"version"`
}

func (r *Router) aiConsent(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req aiConsentRequest
	if !BindJSON(c, &req) {
		return
	}
	if err := r.deps.AI.Consent(c.Request.Context(), scope, req.Version); err != nil {
		if errors.Is(err, ai.ErrInvalid) {
			Fail(c, ErrValidation(fmt.Sprintf("The current notice is version %d.", ai.ConsentVersion)))
			return
		}
		r.aiError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

type aiSummaryRequest struct {
	NoteID string `json:"note_id"`
}

func (r *Router) aiSummary(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req aiSummaryRequest
	if !BindJSON(c, &req) {
		return
	}
	a, err := r.deps.AI.Summarize(c.Request.Context(), scope, req.NoteID)
	if err != nil {
		r.aiError(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

type aiAskRequest struct {
	Question string   `json:"question"`
	NoteIDs  []string `json:"note_ids"`
}

func (r *Router) aiAsk(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req aiAskRequest
	if !BindJSON(c, &req) {
		return
	}
	a, err := r.deps.AI.Ask(c.Request.Context(), scope, req.Question, req.NoteIDs)
	if err != nil {
		r.aiError(c, err)
		return
	}
	c.JSON(http.StatusOK, a)
}

type aiChatMessage struct {
	Role string `json:"role"`
	Text string `json:"text"`
}

type aiChatRequest struct {
	Messages   []aiChatMessage `json:"messages"`
	NoteID     string          `json:"note_id"`
	Timezone   string          `json:"timezone"`
	AllowExtra bool            `json:"allow_extra"`
}

func (r *Router) aiChat(c *gin.Context) {
	scope, ok := r.scope(c)
	if !ok {
		return
	}
	var req aiChatRequest
	if !BindJSON(c, &req) {
		return
	}
	msgs := make([]ai.Message, len(req.Messages))
	for i, m := range req.Messages {
		msgs[i] = ai.Message{Role: m.Role, Text: m.Text}
	}
	reply, err := r.deps.AI.Chat(c.Request.Context(), scope, ai.ChatRequest{
		Messages: msgs, NoteID: req.NoteID, Timezone: req.Timezone, AllowExtra: req.AllowExtra,
	})
	if errors.Is(err, ai.ErrInvalid) {
		Fail(c, ErrValidation("Send 1 to 12 turns that alternate between user and assistant, ending with a question of at most 1000 characters."))
		return
	}
	if err != nil {
		r.aiError(c, err)
		return
	}
	c.JSON(http.StatusOK, reply)
}
