package oauth

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
)

// PGStore is the PostgreSQL Store (tables of migration 0021).
type PGStore struct{ pool *pgxpool.Pool }

// NewPGStore returns the store.
func NewPGStore(pool *pgxpool.Pool) *PGStore { return &PGStore{pool: pool} }

func (s *PGStore) CreateClient(ctx context.Context, c Client) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO oauth_clients (id, name, redirect_uris) VALUES ($1, $2, $3)`, c.ID, c.Name, c.RedirectURIs)
	return err
}

func (s *PGStore) Client(ctx context.Context, id string) (Client, error) {
	var c Client
	err := s.pool.QueryRow(ctx, `SELECT id, name, redirect_uris FROM oauth_clients WHERE id = $1`, id).Scan(&c.ID, &c.Name, &c.RedirectURIs)
	return c, notFound(err)
}

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (s *PGStore) SaveRequest(ctx context.Context, h [32]byte, r Request) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO oauth_requests (id_hash, client_id, redirect_uri, scope, state, code_challenge, nonce, resource, expires_at)
		 VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6, NULLIF($7, ''), NULLIF($8, ''), $9)`,
		h[:], r.ClientID, r.RedirectURI, r.Scope, r.State, r.CodeChallenge, r.Nonce, r.Resource, r.ExpiresAt)
	return err
}

func (s *PGStore) Request(ctx context.Context, h [32]byte, now time.Time) (Request, error) {
	var r Request
	err := s.pool.QueryRow(ctx,
		`SELECT client_id, redirect_uri, scope, COALESCE(state, ''), code_challenge, COALESCE(nonce, ''),
		        COALESCE(resource, ''), COALESCE(user_id::text, ''), expires_at
		 FROM oauth_requests WHERE id_hash = $1 AND expires_at > $2`, h[:], now).
		Scan(&r.ClientID, &r.RedirectURI, &r.Scope, &r.State, &r.CodeChallenge, &r.Nonce, &r.Resource, &r.UserID, &r.ExpiresAt)
	return r, notFound(err)
}

func (s *PGStore) SetRequestUser(ctx context.Context, h [32]byte, userID string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE oauth_requests SET user_id = $2::uuid WHERE id_hash = $1`, h[:], userID)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (s *PGStore) DeleteRequest(ctx context.Context, h [32]byte) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM oauth_requests WHERE id_hash = $1`, h[:])
	return err
}

func (s *PGStore) SaveCode(ctx context.Context, h [32]byte, c Code) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, scope, code_challenge, nonce, resource, expires_at)
		 VALUES ($1, $2, $3::uuid, $4, $5, $6, NULLIF($7, ''), NULLIF($8, ''), $9)`,
		h[:], c.ClientID, c.UserID, c.RedirectURI, c.Scope, c.CodeChallenge, c.Nonce, c.Resource, c.ExpiresAt)
	return err
}

func (s *PGStore) TakeCode(ctx context.Context, h [32]byte, now time.Time) (Code, error) {
	var c Code
	// DELETE … RETURNING makes the code work once even when two requests race for it.
	err := s.pool.QueryRow(ctx,
		`DELETE FROM oauth_codes WHERE code_hash = $1
		 RETURNING client_id, user_id::text, redirect_uri, scope, code_challenge, COALESCE(nonce, ''), COALESCE(resource, ''), expires_at`, h[:]).
		Scan(&c.ClientID, &c.UserID, &c.RedirectURI, &c.Scope, &c.CodeChallenge, &c.Nonce, &c.Resource, &c.ExpiresAt)
	if err != nil {
		return Code{}, notFound(err)
	}
	if !now.Before(c.ExpiresAt) {
		return Code{}, ErrNotFound
	}
	return c, nil
}

const grantColumns = `g.id::text, g.user_id::text, g.client_id, c.name, g.scope, g.created_at, g.last_used_at, g.refresh_expires_at`

func scanGrant(row pgx.Row) (Grant, error) {
	var g Grant
	err := row.Scan(&g.ID, &g.UserID, &g.ClientID, &g.ClientName, &g.Scope, &g.CreatedAt, &g.LastUsedAt, &g.RefreshExpiresAt)
	return g, err
}

func (s *PGStore) CreateGrant(ctx context.Context, g Grant, refresh [32]byte) (Grant, error) {
	var id string
	err := s.pool.QueryRow(ctx,
		`INSERT INTO oauth_grants (user_id, client_id, scope, refresh_hash, refresh_expires_at)
		 VALUES ($1::uuid, $2, $3, $4, $5) RETURNING id::text`,
		g.UserID, g.ClientID, g.Scope, refresh[:], g.RefreshExpiresAt).Scan(&id)
	if err != nil {
		return Grant{}, err
	}
	return s.Grant(ctx, id, g.CreatedAt)
}

func (s *PGStore) Rotate(ctx context.Context, presented, next [32]byte, now time.Time) (Grant, error) {
	var out Grant
	var reuse bool
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var id string
		var current bool
		var rotatedAt *time.Time
		err := tx.QueryRow(ctx,
			`SELECT id::text, refresh_hash = $1, rotated_at FROM oauth_grants
			 WHERE (refresh_hash = $1 OR prev_refresh_hash = $1) AND revoked_at IS NULL AND refresh_expires_at > $2
			 FOR UPDATE`, presented[:], now).Scan(&id, &current, &rotatedAt)
		if err != nil {
			return notFound(err)
		}
		if !current && (rotatedAt == nil || now.Sub(*rotatedAt) > RefreshReuseWait) {
			reuse = true
			_, err := tx.Exec(ctx, `UPDATE oauth_grants SET revoked_at = $2 WHERE id = $1::uuid`, id, now)
			return err
		}
		// The current token retires into prev; a lost reply (the retired one sent again at once) just
		// gets another new token and the unseen one is dropped.
		if current {
			_, err = tx.Exec(ctx,
				`UPDATE oauth_grants SET prev_refresh_hash = refresh_hash, refresh_hash = $2, rotated_at = $3,
				        last_used_at = $3, refresh_expires_at = $4 WHERE id = $1::uuid`, id, next[:], now, now.Add(RefreshLifetime))
		} else {
			_, err = tx.Exec(ctx,
				`UPDATE oauth_grants SET refresh_hash = $2, rotated_at = $3, last_used_at = $3,
				        refresh_expires_at = $4 WHERE id = $1::uuid`, id, next[:], now, now.Add(RefreshLifetime))
		}
		if err != nil {
			return err
		}
		out, err = scanGrant(tx.QueryRow(ctx,
			`SELECT `+grantColumns+` FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id WHERE g.id = $1::uuid`, id))
		return err
	})
	if reuse {
		return Grant{}, ErrReuse
	}
	return out, err
}

func (s *PGStore) Grant(ctx context.Context, id string, now time.Time) (Grant, error) {
	g, err := scanGrant(s.pool.QueryRow(ctx,
		`SELECT `+grantColumns+` FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
		 WHERE g.id = $1::uuid AND g.revoked_at IS NULL AND g.refresh_expires_at > $2`, id, now))
	return g, notFound(err)
}

func (s *PGStore) Touch(ctx context.Context, id string, now time.Time) error {
	_, err := s.pool.Exec(ctx, `UPDATE oauth_grants SET last_used_at = $2 WHERE id = $1::uuid`, id, now)
	return err
}

func (s *PGStore) List(ctx context.Context, userID string, now time.Time) ([]Grant, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+grantColumns+` FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
		 WHERE g.user_id = $1::uuid AND g.revoked_at IS NULL AND g.refresh_expires_at > $2
		 ORDER BY g.created_at DESC LIMIT 100`, userID, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Grant
	for rows.Next() {
		g, err := scanGrant(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *PGStore) Revoke(ctx context.Context, userID, id string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE oauth_grants SET revoked_at = now() WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL`, id, userID)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

func (s *PGStore) RevokeByRefresh(ctx context.Context, h [32]byte) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE oauth_grants SET revoked_at = now() WHERE (refresh_hash = $1 OR prev_refresh_hash = $1) AND revoked_at IS NULL`, h[:])
	return err
}

func (s *PGStore) DeleteExpired(ctx context.Context, now time.Time) error {
	_, err := s.pool.Exec(ctx,
		`WITH a AS (DELETE FROM oauth_requests WHERE expires_at <= $1),
		      b AS (DELETE FROM oauth_codes WHERE expires_at <= $1)
		 DELETE FROM oauth_grants WHERE refresh_expires_at <= $1 OR (revoked_at IS NOT NULL AND revoked_at < $1 - interval '30 days')`, now)
	return err
}
