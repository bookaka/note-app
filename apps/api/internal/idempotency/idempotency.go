// Package idempotency stores the answers to mutating requests that carried an Idempotency-Key, so a
// retry after a lost answer gets the same answer and changes nothing. The key is claimed and the
// answer stored inside the caller's transaction, the same one that makes the change, after the
// caller was granted access by the permission module. Rows are keyed by user and key, so one
// user's key never answers another user's request.
//
// It is a leaf package so both the notes and the folders services use the one table and the one
// set of rules (notes wraps it as notes.ClaimKey and notes.StoreReply).
package idempotency

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"regexp"

	"github.com/jackc/pgx/v5"
)

var (
	// ErrMismatch: the key was used with a different request.
	ErrMismatch = errors.New("idempotency: key reused with a different request")
	// ErrBadKey: the key is not 1 to 64 letters, digits, - or _.
	ErrBadKey = errors.New("idempotency: the key is not valid")
)

var keyShape = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Hash identifies a request: method, path and the body in canonical form (parsed and re-encoded, so
// key order and spacing do not matter). Headers are not part of it.
func Hash(method, path string, body any) ([]byte, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	var canonical any
	if err := json.Unmarshal(raw, &canonical); err != nil {
		return nil, err
	}
	norm, err := json.Marshal(canonical) // map keys are sorted by encoding/json
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256([]byte(method + " " + path + "\n" + string(norm)))
	return sum[:], nil
}

// Stored is an answer stored under a key.
type Stored struct {
	Status int
	Body   []byte // the JSON answer
}

// Claim claims key inside tx. It returns (nil, nil) when the caller owns the key and must do the
// work, or the stored answer when the key was already completed. Two concurrent requests with one
// key serialize on the insert: the second waits, then sees the first's stored answer. An empty key
// means the request carried none: (nil, nil).
func Claim(ctx context.Context, tx pgx.Tx, userID, key string, hash []byte) (*Stored, error) {
	if key == "" {
		return nil, nil
	}
	if !keyShape.MatchString(key) {
		return nil, ErrBadKey
	}
	tag, err := tx.Exec(ctx,
		`INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1::uuid, $2, $3) ON CONFLICT DO NOTHING`,
		userID, key, hash)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 1 {
		return nil, nil
	}
	var storedHash []byte
	var s Stored
	if err := tx.QueryRow(ctx,
		`SELECT request_hash, status, response FROM idempotency_keys WHERE user_id = $1::uuid AND key = $2`,
		userID, key).Scan(&storedHash, &s.Status, &s.Body); err != nil {
		return nil, err
	}
	if string(storedHash) != string(hash) {
		return nil, ErrMismatch
	}
	return &s, nil
}

// Store stores the answer under the key, in the same transaction as the change. entityID is the
// note or folder the answer is about (kept in the note_id column, which predates folders), so a
// purge can drop the stored copies of that entity's data. An empty key stores nothing.
func Store(ctx context.Context, tx pgx.Tx, userID, key, entityID string, status int, answer any) error {
	if key == "" {
		return nil
	}
	body, err := json.Marshal(answer)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`UPDATE idempotency_keys SET status = $3, response = $4, note_id = $5::uuid WHERE user_id = $1::uuid AND key = $2`,
		userID, key, status, body, entityID)
	return err
}
