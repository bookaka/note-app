package recall

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Dim is the size of the vectors the database column holds (multilingual-e5-small).
const Dim = 384

// Kind says what a text is for. The e5 models are trained with these prefixes: a question is
// "query: ...", a passage of a note is "passage: ...". Leaving them out makes the results worse.
type Kind string

const (
	ForQuestion Kind = "query"
	ForPassage  Kind = "passage"
)

// ErrUnavailable means the embedding service did not give vectors (it is off, still starting, or
// refused). The index waits and tries again; a search says so.
var ErrUnavailable = errors.New("recall: the embedding service is not available")

// Embedder turns texts into vectors.
type Embedder interface {
	// Embed returns one vector of Dim numbers per text, in order. Vectors are unit length.
	Embed(ctx context.Context, kind Kind, texts []string) ([][]float32, error)
	// Model names the model; vectors of different models are never compared.
	Model() string
}

// HTTPEmbedder talks to a Hugging Face text-embeddings-inference server (the "embed" service).
type HTTPEmbedder struct {
	url   string
	model string
	hc    *http.Client
}

// batchSize is how many texts go in one request (the service accepts 16).
const batchSize = 16

// NewHTTPEmbedder returns a client for the service at baseURL ("http://embed:80").
func NewHTTPEmbedder(baseURL, model string) *HTTPEmbedder {
	return &HTTPEmbedder{
		url:   strings.TrimRight(baseURL, "/"),
		model: model,
		hc:    &http.Client{Timeout: 90 * time.Second},
	}
}

// Model implements Embedder.
func (e *HTTPEmbedder) Model() string { return e.model }

// Embed implements Embedder.
func (e *HTTPEmbedder) Embed(ctx context.Context, kind Kind, texts []string) ([][]float32, error) {
	out := make([][]float32, 0, len(texts))
	for start := 0; start < len(texts); start += batchSize {
		end := min(start+batchSize, len(texts))
		part, err := e.embedBatch(ctx, kind, texts[start:end])
		if err != nil {
			return nil, err
		}
		out = append(out, part...)
	}
	return out, nil
}

func (e *HTTPEmbedder) embedBatch(ctx context.Context, kind Kind, texts []string) ([][]float32, error) {
	inputs := make([]string, len(texts))
	for i, t := range texts {
		inputs[i] = string(kind) + ": " + t
	}
	body, err := json.Marshal(map[string]any{"inputs": inputs, "truncate": true, "normalize": true})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.url+"/embed", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: status %d", ErrUnavailable, resp.StatusCode)
	}
	var vecs [][]float32
	if err := json.Unmarshal(raw, &vecs); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if len(vecs) != len(texts) {
		return nil, fmt.Errorf("%w: asked for %d vectors, got %d", ErrUnavailable, len(texts), len(vecs))
	}
	for _, v := range vecs {
		if len(v) != Dim {
			return nil, fmt.Errorf("%w: a vector of %d numbers, the database holds %d (is EMBED_MODEL the 384-dimension model?)", ErrUnavailable, len(v), Dim)
		}
	}
	return vecs, nil
}

// vectorLiteral writes a vector the way pgvector reads it: [0.1,0.2,...].
func vectorLiteral(v []float32) string {
	var b strings.Builder
	b.Grow(len(v) * 11)
	b.WriteByte('[')
	for i, f := range v {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, "%g", f)
	}
	b.WriteByte(']')
	return b.String()
}
