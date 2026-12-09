// Package ai answers questions about notes and summarizes them (P8, BR8, R6.AC6-AC8). Which AI
// service does the work is a strategy: a Provider, chosen once at start by AI_PROVIDER in
// NewProvider. The server ships with the feature off; "gemini" (gemini.go) is the real one.
//
// To add one: implement Provider in its own file, add a case to
// NewProvider that reads its key from the environment, and set AI_PROVIDER. Nothing else changes:
// permission checks, consent, caps and prompt building live in Service, not in providers.
package ai

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// Message is one turn given to a provider.
type Message struct {
	Role string // "user" or "assistant"
	Text string
}

// Completion is what a provider is asked to do: answer the last user message under the system
// prompt, in plain text, with no tools.
type Completion struct {
	System    string
	Messages  []Message
	MaxTokens int
	// Temperature is how freely the service words things; 0 keeps it closest to the given text.
	Temperature float64
	// JSON asks for the answer as one JSON document (the prompt says which shape).
	JSON bool
}

// Result is a provider's answer and what it cost.
type Result struct {
	Text         string
	InputTokens  int64
	OutputTokens int64
	// Refused is true when the service declined to answer; Text then explains it for the user.
	Refused bool
}

// Provider is an AI service.
type Provider interface {
	// Name identifies the provider in /v1/ai and in logs.
	Name() string
	// Complete answers one request. An error means it could not answer now (network, outage, rate
	// limit); the caller reports "try again later".
	Complete(ctx context.Context, c Completion) (Result, error)
}

// ErrDisabled is returned by the disabled provider: no AI service is configured.
var ErrDisabled = errors.New("ai: no AI provider is configured")

// Disabled is the default provider: the feature is off.
type Disabled struct{}

// Name implements Provider.
func (Disabled) Name() string { return "disabled" }

// Complete implements Provider.
func (Disabled) Complete(context.Context, Completion) (Result, error) { return Result{}, ErrDisabled }

// Echo answers without any network: it repeats how many notes and characters it was given. It is
// for local trials of the app and for tests, never for real answers.
type Echo struct{}

// Name implements Provider.
func (Echo) Name() string { return "echo" }

// Complete implements Provider.
func (Echo) Complete(_ context.Context, c Completion) (Result, error) {
	last := ""
	if n := len(c.Messages); n > 0 {
		last = c.Messages[n-1].Text
	}
	notes := strings.Count(last, noteOpen)
	text := fmt.Sprintf("(echo) %d note(s), %d characters of context.", notes, len(last))
	return Result{Text: text, InputTokens: int64(len(c.System)+len(last)) / 4, OutputTokens: int64(len(text)) / 4}, nil
}

// NewProvider returns the provider named by AI_PROVIDER ("" or "disabled": off). getenv gives the
// provider's own settings (its key). An unknown name is an error, so a typo stops the server.
func NewProvider(name string, getenv func(string) string) (Provider, error) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "", "disabled", "off":
		return Disabled{}, nil
	case "echo":
		return Echo{}, nil
	case "gemini":
		if getenv == nil {
			getenv = func(string) string { return "" }
		}
		return newGemini(getenv)
	default:
		return nil, fmt.Errorf("AI_PROVIDER: %q is not a known provider (known: disabled, echo, gemini)", name)
	}
}
