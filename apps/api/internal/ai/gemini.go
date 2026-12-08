package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Gemini settings read from the environment by NewProvider.
const (
	envGeminiKey   = "GEMINI_API_KEY"
	envGeminiModel = "GEMINI_MODEL"
	envGeminiBase  = "GEMINI_BASE_URL" // for tests and proxies; the public API when empty

	defaultGeminiModel = "gemini-2.5-flash"
	defaultGeminiBase  = "https://generativelanguage.googleapis.com"
	geminiTimeout      = 45 * time.Second
	maxGeminiReply     = 1 << 20
)

// Gemini answers through Google's Gemini API (generateContent over REST). It sends only what the
// Service gives it. The key goes in a request header; it is never put in a URL, a log line or an
// error, and neither is the response body.
type Gemini struct {
	key, model, base string
	client           *http.Client
}

// newGemini returns the provider; the key must not be empty.
func newGemini(getenv func(string) string) (*Gemini, error) {
	key := strings.TrimSpace(getenv(envGeminiKey))
	if key == "" {
		return nil, fmt.Errorf("AI_PROVIDER=gemini needs %s", envGeminiKey)
	}
	model := strings.TrimSpace(getenv(envGeminiModel))
	if model == "" {
		model = defaultGeminiModel
	}
	base := strings.TrimRight(strings.TrimSpace(getenv(envGeminiBase)), "/")
	if base == "" {
		base = defaultGeminiBase
	}
	if u, err := url.Parse(base); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return nil, fmt.Errorf("%s is not a web address", envGeminiBase)
	}
	if strings.ContainsAny(model, "/?# ") {
		return nil, fmt.Errorf("%s is not a model name", envGeminiModel)
	}
	return &Gemini{key: key, model: model, base: base, client: &http.Client{Timeout: geminiTimeout}}, nil
}

// Name implements Provider.
func (g *Gemini) Name() string { return "gemini" }

type gPart struct {
	Text string `json:"text"`
}

type gContent struct {
	Role  string  `json:"role,omitempty"`
	Parts []gPart `json:"parts"`
}

type gRequest struct {
	SystemInstruction *gContent  `json:"systemInstruction,omitempty"`
	Contents          []gContent `json:"contents"`
	GenerationConfig  gConfig    `json:"generationConfig"`
}

type gConfig struct {
	MaxOutputTokens  int              `json:"maxOutputTokens,omitempty"`
	Temperature      float64          `json:"temperature"`
	ResponseMIMEType string           `json:"responseMimeType,omitempty"`
	ThinkingConfig   *gThinkingConfig `json:"thinkingConfig,omitempty"`
}

type gThinkingConfig struct {
	ThinkingBudget int `json:"thinkingBudget"`
}

type gResponse struct {
	Candidates []struct {
		Content      gContent `json:"content"`
		FinishReason string   `json:"finishReason"`
	} `json:"candidates"`
	PromptFeedback struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
	UsageMetadata struct {
		PromptTokenCount     int64 `json:"promptTokenCount"`
		CandidatesTokenCount int64 `json:"candidatesTokenCount"`
		ThoughtsTokenCount   int64 `json:"thoughtsTokenCount"`
	} `json:"usageMetadata"`
}

// Complete implements Provider.
func (g *Gemini) Complete(ctx context.Context, c Completion) (Result, error) {
	req := gRequest{GenerationConfig: gConfig{MaxOutputTokens: c.MaxTokens, Temperature: c.Temperature}}
	if c.JSON {
		req.GenerationConfig.ResponseMIMEType = "application/json"
	}
	// 2.5 Flash thinks by default and the thinking counts against the output limit; an answer read
	// from given passages does not need it.
	if strings.Contains(g.model, "2.5-flash") {
		req.GenerationConfig.ThinkingConfig = &gThinkingConfig{ThinkingBudget: 0}
	}
	if c.System != "" {
		req.SystemInstruction = &gContent{Parts: []gPart{{Text: c.System}}}
	}
	for _, m := range c.Messages {
		role := "user"
		if m.Role == "assistant" {
			role = "model"
		}
		req.Contents = append(req.Contents, gContent{Role: role, Parts: []gPart{{Text: m.Text}}})
	}
	body, err := json.Marshal(req)
	if err != nil {
		return Result{}, err
	}
	endpoint := g.base + "/v1beta/models/" + url.PathEscape(g.model) + ":generateContent"
	hr, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return Result{}, errors.New("gemini: bad request")
	}
	hr.Header.Set("Content-Type", "application/json")
	hr.Header.Set("x-goog-api-key", g.key)
	resp, err := g.client.Do(hr)
	if err != nil {
		// Say why (a refused connection, a timeout, a cancelled request) but not more: the key is in
		// a header and never in the error, and the address is the operator's own.
		cause := "request failed"
		var ue *url.Error
		if errors.As(err, &ue) {
			cause = ue.Err.Error()
		}
		return Result{}, fmt.Errorf("gemini: no answer from the service (%s)", cause)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxGeminiReply))
	if err != nil {
		return Result{}, errors.New("gemini: the answer was cut off")
	}
	if resp.StatusCode != http.StatusOK {
		return Result{}, fmt.Errorf("gemini: the service answered %d", resp.StatusCode)
	}
	var out gResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		return Result{}, errors.New("gemini: the answer could not be read")
	}
	res := Result{
		InputTokens:  out.UsageMetadata.PromptTokenCount,
		OutputTokens: out.UsageMetadata.CandidatesTokenCount + out.UsageMetadata.ThoughtsTokenCount,
	}
	if out.PromptFeedback.BlockReason != "" || len(out.Candidates) == 0 {
		res.Refused = true
		res.Text = "The AI service declined to answer this."
		return res, nil
	}
	cand := out.Candidates[0]
	var b strings.Builder
	for _, p := range cand.Content.Parts {
		b.WriteString(p.Text)
	}
	res.Text = b.String()
	switch cand.FinishReason {
	case "SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII":
		res.Refused = true
		res.Text = "The AI service declined to answer this."
	case "MAX_TOKENS":
		// a cut answer is not a whole answer: with JSON it cannot be read, so say so instead
		return res, errors.New("gemini: the answer was longer than allowed")
	}
	return res, nil
}
