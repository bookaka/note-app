package links

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PGStore is the PostgreSQL store.
type PGStore struct{ pool *pgxpool.Pool }

// NewPGStore returns the store.
func NewPGStore(pool *pgxpool.Pool) *PGStore { return &PGStore{pool: pool} }

func (s *PGStore) Get(ctx context.Context, noteID string) (Link, bool, error) {
	var l Link
	err := s.pool.QueryRow(ctx, `SELECT token, created_at FROM note_links WHERE note_id = $1::uuid`, noteID).
		Scan(&l.Token, &l.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Link{}, false, nil
	}
	return l, err == nil, err
}

func (s *PGStore) Create(ctx context.Context, noteID, userID, token string) (Link, error) {
	var l Link
	err := s.pool.QueryRow(ctx,
		`INSERT INTO note_links (note_id, token, created_by) VALUES ($1::uuid, $2, $3::uuid)
		 ON CONFLICT (note_id) DO UPDATE SET note_id = note_links.note_id
		 RETURNING token, created_at`, noteID, token, userID).Scan(&l.Token, &l.CreatedAt)
	return l, err
}

func (s *PGStore) Delete(ctx context.Context, noteID string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM note_links WHERE note_id = $1::uuid`, noteID)
	return err
}

func (s *PGStore) Find(ctx context.Context, token string) (string, string, bool, error) {
	var noteID, by string
	err := s.pool.QueryRow(ctx, `SELECT note_id::text, created_by::text FROM note_links WHERE token = $1`, token).
		Scan(&noteID, &by)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, nil
	}
	return noteID, by, err == nil, err
}
