package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func geminiEnv(base string) func(string) string {
	return func(k string) string {
		switch k {
		case envGeminiKey:
			return "secret-key-123"
		case envGeminiBase:
			return base
		}
		return ""
	}
}

func TestGeminiNeedsAKeyAndAGoodModel(t *testing.T) {
	if _, err := NewProvider("gemini", func(string) string { return "" }); err == nil || !strings.Contains(err.Error(), "GEMINI_API_KEY") {
		t.Errorf("no key must stop the server naming the variable: %v", err)
	}
	env := func(k string) string {
		return map[string]string{envGeminiKey: "k", envGeminiModel: "a/b"}[k]
	}
	if _, err := NewProvider("gemini", env); err == nil {
		t.Error("a model name with a slash must be refused")
	}
	p, err := NewProvider("Gemini", geminiEnv(""))
	if err != nil || p.Name() != "gemini" {
		t.Errorf("gemini: %v %v", p, err)
	}
}

func TestGeminiSendsOnlyWhatItIsGivenAndKeepsTheKeyInTheHeader(t *testing.T) {
	var gotPath, gotKey, gotQuery string
	var got gRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotKey, gotQuery = r.URL.Path, r.Header.Get("x-goog-api-key"), r.URL.RawQuery
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"{\"found\":false}"}]},"finishReason":"STOP"}],
			"usageMetadata":{"promptTokenCount":120,"candidatesTokenCount":7,"thoughtsTokenCount":3}}`))
	}))
	defer srv.Close()
	p, err := newGemini(geminiEnv(srv.URL))
	if err != nil {
		t.Fatal(err)
	}
	res, err := p.Complete(context.Background(), Completion{
		System: "sys", MaxTokens: 100, JSON: true,
		Messages: []Message{{Role: "user", Text: "hi"}, {Role: "assistant", Text: "hello"}, {Role: "user", Text: "q"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Text != `{"found":false}` || res.InputTokens != 120 || res.OutputTokens != 10 || res.Refused {
		t.Errorf("result: %+v", res)
	}
	if gotPath != "/v1beta/models/gemini-2.5-flash:generateContent" || gotKey != "secret-key-123" || gotQuery != "" {
		t.Errorf("request: path=%q key=%q query=%q (the key belongs in the header only)", gotPath, gotKey, gotQuery)
	}
	if got.SystemInstruction == nil || got.SystemInstruction.Parts[0].Text != "sys" || len(got.Contents) != 3 ||
		got.Contents[1].Role != "model" || got.GenerationConfig.ResponseMIMEType != "application/json" ||
		got.GenerationConfig.Temperature != 0 || got.GenerationConfig.ThinkingConfig == nil {
		t.Errorf("body: %+v", got)
	}
}

func TestGeminiFailuresAreErrorsThatNameNeitherKeyNorBody(t *testing.T) {
	cases := map[string]struct {
		status int
		body   string
	}{
		"http error": {http.StatusTooManyRequests, `{"error":{"message":"quota for secret-key-123"}}`},
		"not json":   {http.StatusOK, `<html>`},
		"cut off":    {http.StatusOK, `{"candidates":[{"content":{"parts":[{"text":"{\"fo"}]},"finishReason":"MAX_TOKENS"}]}`},
	}
	for name, c := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(c.status)
			_, _ = w.Write([]byte(c.body))
		}))
		p, _ := newGemini(geminiEnv(srv.URL))
		_, err := p.Complete(context.Background(), Completion{Messages: []Message{{Role: "user", Text: "q"}}})
		srv.Close()
		if err == nil {
			t.Errorf("%s: want an error", name)
			continue
		}
		if strings.Contains(err.Error(), "secret-key-123") || strings.Contains(err.Error(), "quota") {
			t.Errorf("%s: the error leaks: %v", name, err)
		}
	}
}

func TestGeminiBlockedAnswersAreRefusals(t *testing.T) {
	for name, body := range map[string]string{
		"prompt blocked": `{"promptFeedback":{"blockReason":"SAFETY"}}`,
		"answer blocked": `{"candidates":[{"content":{"parts":[]},"finishReason":"SAFETY"}]}`,
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) }))
		p, _ := newGemini(geminiEnv(srv.URL))
		res, err := p.Complete(context.Background(), Completion{Messages: []Message{{Role: "user", Text: "q"}}})
		srv.Close()
		if err != nil || !res.Refused {
			t.Errorf("%s: %+v %v", name, res, err)
		}
	}
}
