package auth

import (
	"context"
	"errors"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Refusals of CreateUserTx.
var (
	ErrAccountLimit  = errors.New("auth: account limit reached")
	ErrAccountExists = errors.New("auth: an account with that email exists")
)

var emailShape = regexp.MustCompile(`^[^@\s[:cntrl:]]+@[^@\s[:cntrl:]]+\.[^@\s[:cntrl:]]+$`)

// ValidEmail says whether s looks like an email address the accounts table takes.
func ValidEmail(s string) bool { return len(s) <= 320 && emailShape.MatchString(s) }

// AccountRoomTx locks the server settings and says whether one more account fits. The lock makes the
// check and the creation one step: concurrent callers wait here.
func AccountRoomTx(ctx context.Context, tx pgx.Tx) error {
	var limit, used int
	if err := tx.QueryRow(ctx, `SELECT account_limit FROM server_settings WHERE id = 1 FOR UPDATE`).Scan(&limit); err != nil {
		return err
	}
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM users WHERE disabled_at IS NULL`).Scan(&used); err != nil {
		return err
	}
	if used >= limit {
		return ErrAccountLimit
	}
	return nil
}

// CreateUserTx creates an account inside tx, within the server's account limit, and returns its id.
// An invitation, an email sign-up and a Google sign-up all end here; an empty passwordHash makes an
// account with no password (it signs in through its linked identity).
func CreateUserTx(ctx context.Context, tx pgx.Tx, email, passwordHash string) (string, error) {
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE email = $1)`, email).Scan(&exists); err != nil {
		return "", err
	}
	if exists {
		return "", ErrAccountExists
	}
	if err := AccountRoomTx(ctx, tx); err != nil {
		return "", err
	}
	var id string
	err := tx.QueryRow(ctx,
		`INSERT INTO users (email, password_hash) VALUES ($1, NULLIF($2, '')) RETURNING id::text`, email, passwordHash).Scan(&id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return "", ErrAccountExists
	}
	return id, err
}
