// Package recalltest holds an embedder for tests: no model, no network. Texts that share words get
// vectors that point the same way, which is enough to test the index and the search around it.
package recalltest

import (
	"context"
	"hash/fnv"
	"math"
	"strings"
	"unicode"

	"note/api/internal/recall"
)

// Embedder is a bag-of-words embedder: each word adds weight to a few of the 384 slots chosen by its
// hash, and the vector is made unit length.
type Embedder struct {
	// Down makes every call fail with ErrUnavailable, like a service that is off.
	Down bool
	// Calls counts the texts embedded.
	Calls int
}

// Model implements recall.Embedder.
func (*Embedder) Model() string { return "test-bag-of-words" }

// Embed implements recall.Embedder.
func (e *Embedder) Embed(_ context.Context, _ recall.Kind, texts []string) ([][]float32, error) {
	if e.Down {
		return nil, recall.ErrUnavailable
	}
	out := make([][]float32, len(texts))
	for i, t := range texts {
		e.Calls++
		out[i] = Vector(t)
	}
	return out, nil
}

// Vector is the vector of one text.
func Vector(text string) []float32 {
	v := make([]float32, recall.Dim)
	words := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
	for _, w := range words {
		h := fnv.New64a()
		_, _ = h.Write([]byte(w))
		s := h.Sum64()
		for k := 0; k < 3; k++ {
			v[int((s>>(k*16))%recall.Dim)] += 1
		}
	}
	var norm float64
	for _, f := range v {
		norm += float64(f * f)
	}
	if norm == 0 {
		v[0] = 1
		return v
	}
	n := float32(math.Sqrt(norm))
	for i := range v {
		v[i] /= n
	}
	return v
}
