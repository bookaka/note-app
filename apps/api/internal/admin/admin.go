// Package admin holds the operator commands: creating the first account, resetting a password, the
// account limit, removing an account and replaying the audit log after a restore. There is no HTTP
// endpoint for any of them. Passwords come only from the terminal or standard input.
// Accounts are named by their email only (usernames no longer sign in).
package admin

import (
	"context"
	"errors"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/permission"
	"note/api/internal/teams"
)

// ErrAlreadyBootstrapped means an account already exists, so no first account can be created.
var ErrAlreadyBootstrapped = errors.New("admin: accounts already exist")

// Env is what the commands need. They work on the database directly (no signing key): a reset
// ends the sessions there and announces it, so the server closes their sockets.
type Env struct {
	Pool  *pgxpool.Pool
	Audit *audit.Logger
	Authz *permission.Authorizer
	Teams *teams.Service
}

// NewEnv builds the environment of the operator commands.
func NewEnv(pool *pgxpool.Pool, auditLog *audit.Logger) *Env {
	authz := permission.New()
	return &Env{Pool: pool, Audit: auditLog, Authz: authz, Teams: teams.New(pool, authz, auditLog)}
}

const (
	minPasswordBytes = 12
	bootstrapLockKey = 727275 // advisory lock so two bootstraps cannot both see an empty table
)

var emailShape = regexp.MustCompile(`^[^@\s[:cntrl:]]+@[^@\s[:cntrl:]]+$`)

func validatePassword(password string) error {
	if len(password) < minPasswordBytes {
		return errors.New("admin: the password must be at least 12 bytes")
	}
	return nil
}

// Bootstrap creates the first account. It succeeds only while the users table is empty, and two
// simultaneous calls create exactly one account.
func Bootstrap(ctx context.Context, e *Env, email, password string) (string, error) {
	if len(email) > 320 || !emailShape.MatchString(email) {
		return "", errors.New("admin: the email address is not valid")
	}
	if err := validatePassword(password); err != nil {
		return "", err
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return "", err
	}

	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return "", errors.New("admin: cannot reach the database")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, bootstrapLockKey); err != nil {
		return "", errors.New("admin: cannot lock the users table")
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users)`).Scan(&exists); err != nil {
		return "", errors.New("admin: the users table is not available (is the database migrated?)")
	}
	if exists {
		return "", ErrAlreadyBootstrapped
	}
	var id string
	if err := tx.QueryRow(ctx,
		`INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id::text`,
		email, hash).Scan(&id); err != nil {
		return "", errors.New("admin: the account could not be created")
	}
	if err := tx.Commit(ctx); err != nil {
		return "", errors.New("admin: the account could not be saved")
	}
	e.Audit.Event("account_bootstrapped", map[string]string{"user_id": id, "actor": "cli"})
	return id, nil
}

// ResetPassword sets a new password for the enabled account with this email (any letter case; a
// username is not looked up) and ends every session of that account.
func ResetPassword(ctx context.Context, e *Env, email, password string) error {
	if err := validatePassword(password); err != nil {
		return err
	}
	user, err := auth.NewPGAccounts(e.Pool).FindByEmail(ctx, email)
	if err != nil {
		return err
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return err
	}
	// One transaction: the new password and the end of every session succeed or fail together,
	// and the revocation is announced to the server process when (and only when) it commits.
	tx, err := e.Pool.Begin(ctx)
	if err != nil {
		return errors.New("admin: cannot reach the database")
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	tag, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2 WHERE id = $1::uuid AND disabled_at IS NULL`, user.ID, hash)
	if err != nil {
		return errors.New("admin: the password could not be changed")
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	if err := auth.RevokeAllTx(ctx, tx, user.ID); err != nil {
		return errors.New("admin: the sessions could not be ended, so the password was not changed")
	}
	if err := tx.Commit(ctx); err != nil {
		return errors.New("admin: the change could not be saved")
	}
	e.Audit.Event("password_reset", map[string]string{"user_id": user.ID, "actor": "cli"})
	return nil
}
