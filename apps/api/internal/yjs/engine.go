// Package yjs is the seam between the server and a Yjs implementation. The server stores and
// relays update bytes unchanged; it only needs an engine to check that an update is well formed
// (Validate), to compact many updates into one (Merge), to build what a client lacks (Diff), and
// to read plain text (PlainText). The implementation is a pure-Go port chosen by spike S1.
package yjs

import "errors"

// MaxUpdateBytes is the largest update the engine will look at (the server enforces the same
// limit before storing). The library does not bound its input, so this check comes first.
const MaxUpdateBytes = 4 << 20

// MaxStateBytes is the largest stored state (a snapshot or a merged log) the engine will handle.
const MaxStateBytes = 16 << 20

var (
	// ErrInvalidUpdate means the bytes are not a well formed Yjs update (or the library failed on them).
	ErrInvalidUpdate = errors.New("yjs: invalid update")
	// ErrTooLarge means an update is over MaxUpdateBytes or a state is over MaxStateBytes.
	ErrTooLarge = errors.New("yjs: update too large")
	// ErrNoUpdates means there was nothing to merge.
	ErrNoUpdates = errors.New("yjs: no updates to merge")
)

// Engine reads and combines Yjs (version 1) updates. Methods are safe for concurrent use and never
// panic: a failure inside the library is returned as ErrInvalidUpdate.
type Engine interface {
	// Validate checks that update is a well formed update without building a document.
	Validate(update []byte) error
	// Merge combines updates (in any order) into one equivalent update, for compaction.
	Merge(updates [][]byte) ([]byte, error)
	// Diff returns what a client with the given state vector lacks, taken from state. state MUST
	// be a complete state: the merge of the snapshot and every update stored after it. Passing a
	// partial log can silently lose data, because the library drops blocks whose dependencies are
	// missing. An empty state vector returns a copy of the full state without parsing it.
	Diff(state []byte, stateVector []byte) ([]byte, error)
	// StateVector returns the state vector of an update.
	StateVector(update []byte) ([]byte, error)
	// PlainText returns the text of the named XML fragment, one line per text block.
	PlainText(state []byte, fragment string) (string, error)
}
