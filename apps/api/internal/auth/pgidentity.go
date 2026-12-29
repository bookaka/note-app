package auth

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// FindByIdentity returns the enabled account linked to a provider identity.
func (a *PGAccounts) FindByIdentity(ctx context.Context, provider, subject string) (*User, error) {
	if provider == "" || subject == "" || len(subject) > 255 {
		return nil, ErrUserNotFound
	}
	var u User
	err := a.pool.QueryRow(ctx,
		`SELECT u.id::text, u.email::text, coalesce(u.username::text, ''), coalesce(u.password_hash, '')
		 FROM oauth_identities i JOIN users u ON u.id = i.user_id
		 WHERE i.provider = $1 AND i.subject = $2 AND u.disabled_at IS NULL`, provider, subject).
		Scan(&u.ID, &u.Email, &u.Username, &u.PasswordHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

// HasIdentity reports whether the account has a linked identity for the provider.
func (a *PGAccounts) HasIdentity(ctx context.Context, userID, provider string) (bool, error) {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return false, nil
	}
	var exists bool
	err := a.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM oauth_identities WHERE user_id = $1::uuid AND provider = $2)`,
		userID, provider).Scan(&exists)
	return exists, err
}

// LinkIdentity links a provider identity to an enabled account. The database enforces that one
// provider identity belongs to one account and that an account has one identity per provider, so
// two concurrent callbacks cannot both succeed.
func (a *PGAccounts) LinkIdentity(ctx context.Context, userID, provider, subject, email string) error {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return ErrUserNotFound
	}
	if len(email) > 320 {
		email = email[:320]
	}
	tag, err := a.pool.Exec(ctx,
		`INSERT INTO oauth_identities (user_id, provider, subject, email_at_link)
		 SELECT id, $2, $3, $4 FROM users WHERE id = $1::uuid AND disabled_at IS NULL`,
		userID, provider, subject, email)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		if pgErr.ConstraintName == "oauth_identities_user_id_provider_key" {
			return ErrAlreadyLinked
		}
		return ErrIdentityTaken
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return ErrUserNotFound
	}
	return nil
}

// CreateWithIdentity creates an account with no password for email, within the account limit, and
// links the provider identity to it, in one transaction. It returns ErrAccountExists when the email
// has an account, ErrIdentityTaken when the identity is linked already, and ErrAccountLimit.
func (a *PGAccounts) CreateWithIdentity(ctx context.Context, provider, email, subject string) (*User, error) {
	if provider == "" || subject == "" || len(subject) > 255 || !ValidEmail(email) {
		return nil, ErrUserNotFound
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	id, err := CreateUserTx(ctx, tx, email, "")
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO oauth_identities (user_id, provider, subject, email_at_link) VALUES ($1::uuid, $2, $3, $4)`,
		id, provider, subject, email)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return nil, ErrIdentityTaken
	}
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &User{ID: id, Email: email}, nil
}

// UnlinkIdentity removes the account's identity for the provider, but never the last way to sign
// in: an account without a password keeps its identity. The account row is locked so a concurrent
// password change or unlink cannot slip past the check.
func (a *PGAccounts) UnlinkIdentity(ctx context.Context, userID, provider string) error {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return ErrUserNotFound
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var hash string
	err = tx.QueryRow(ctx,
		`SELECT coalesce(password_hash, '') FROM users WHERE id = $1::uuid AND disabled_at IS NULL FOR UPDATE`, userID).Scan(&hash)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrUserNotFound
	}
	if err != nil {
		return err
	}
	if hash == "" {
		return ErrLastMethod
	}
	if _, err := tx.Exec(ctx, `DELETE FROM oauth_identities WHERE user_id = $1::uuid AND provider = $2`, userID, provider); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// PGFlows stores pending Google flows and one-time login codes. Take* is a single
// DELETE ... RETURNING, so a record can be used by exactly one caller even under concurrency.
type PGFlows struct{ pool *pgxpool.Pool }

// NewPGFlows returns the PostgreSQL flow store.
func NewPGFlows(pool *pgxpool.Pool) *PGFlows { return &PGFlows{pool: pool} }

// SaveFlow stores a pending flow.
func (f *PGFlows) SaveFlow(ctx context.Context, r FlowRecord) error {
	var link any
	if r.LinkUserID != "" {
		id, ok := normalizeUUID(r.LinkUserID)
		if !ok {
			return ErrUserNotFound
		}
		link = id
	}
	_, err := f.pool.Exec(ctx,
		`INSERT INTO oauth_flows (state_hash, nonce_hash, server_verifier, app_challenge, redirect_uri, link_user_id, expires_at)
		 VALUES ($1, $2, $3, $4, $5, $6::uuid, $7)`,
		r.StateHash, r.NonceHash, r.ServerVerifier, r.AppChallenge, r.RedirectURI, link, r.ExpiresAt)
	return err
}

// TakeFlow removes and returns a flow, or ErrBadState.
func (f *PGFlows) TakeFlow(ctx context.Context, stateHash []byte) (FlowRecord, error) {
	r := FlowRecord{StateHash: stateHash}
	var link *string
	err := f.pool.QueryRow(ctx,
		`DELETE FROM oauth_flows WHERE state_hash = $1
		 RETURNING nonce_hash, server_verifier, app_challenge, redirect_uri, link_user_id::text, expires_at`, stateHash).
		Scan(&r.NonceHash, &r.ServerVerifier, &r.AppChallenge, &r.RedirectURI, &link, &r.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return FlowRecord{}, ErrBadState
	}
	if err != nil {
		return FlowRecord{}, err
	}
	if link != nil {
		r.LinkUserID = *link
	}
	return r, nil
}

// SaveCode stores a one-time login code.
func (f *PGFlows) SaveCode(ctx context.Context, c CodeRecord) error {
	userID, ok := normalizeUUID(c.UserID)
	if !ok {
		return ErrUserNotFound
	}
	kind := c.Kind
	if kind == "" {
		kind = "login"
	}
	var subject, email any
	if c.Subject != "" {
		subject = c.Subject
	}
	if c.Email != "" {
		email = c.Email
	}
	_, err := f.pool.Exec(ctx,
		`INSERT INTO login_codes (code_hash, user_id, app_challenge, expires_at, kind, subject, email)
		 VALUES ($1, $2::uuid, $3, $4, $5, $6, $7)`,
		c.CodeHash, userID, c.AppChallenge, c.ExpiresAt, kind, subject, email)
	return err
}

// TakeCode removes and returns a login code, or ErrBadCode.
func (f *PGFlows) TakeCode(ctx context.Context, codeHash []byte) (CodeRecord, error) {
	c := CodeRecord{CodeHash: codeHash}
	var subject, email *string
	err := f.pool.QueryRow(ctx,
		`DELETE FROM login_codes WHERE code_hash = $1
		 RETURNING user_id::text, app_challenge, expires_at, kind, subject, email::text`, codeHash).
		Scan(&c.UserID, &c.AppChallenge, &c.ExpiresAt, &c.Kind, &subject, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		return CodeRecord{}, ErrBadCode
	}
	if err != nil {
		return CodeRecord{}, err
	}
	if subject != nil {
		c.Subject = *subject
	}
	if email != nil {
		c.Email = *email
	}
	return c, nil
}

// DeleteExpired removes flows and codes past their expiry.
func (f *PGFlows) DeleteExpired(ctx context.Context, now time.Time) (int, error) {
	total := 0
	for _, table := range []string{"oauth_flows", "login_codes"} {
		tag, err := f.pool.Exec(ctx, `DELETE FROM `+table+` WHERE expires_at < $1`, now)
		if err != nil {
			return total, err
		}
		total += int(tag.RowsAffected())
	}
	return total, nil
}
