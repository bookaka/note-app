// Package account lets a person erase their own account (what Google Play and the privacy rules ask
// for). Erasing removes what the person made: their notes (purged at once, with their history,
// comments, attachments and shares), folders, tasks, devices, connected apps, AI consent and usage,
// the comments they wrote elsewhere and the share links they made. Their team memberships end (a team
// they were alone in is deleted; one with other members goes to the longest-standing member).
// Notes other people own, that were shared with the person, are not touched.
// The user row stays as an empty tombstone (the email is replaced, the password and name removed, the
// account disabled) because the sync log and the audit trail refer to it by id.
package account

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/db"
	"note/api/internal/lifecycle"
	"note/api/internal/permission"
	"note/api/internal/teams"
)

// ErrNotFound means there is no enabled account with that id.
var ErrNotFound = errors.New("account: no such enabled account")

// Service erases accounts.
type Service struct {
	pool  *pgxpool.Pool
	authz *permission.Authorizer
	teams *teams.Service
	audit *audit.Logger
}

// New returns the service.
func New(pool *pgxpool.Pool, authz *permission.Authorizer, t *teams.Service, a *audit.Logger) *Service {
	return &Service{pool: pool, authz: authz, teams: t, audit: a}
}

// Report says how much was removed.
type Report struct {
	Notes int
}

// Erase removes the account's data and disables it. It is safe to run again after a failure: the
// steps that already happened find nothing left to do. Sessions end first, so the person is signed
// out everywhere while the rest runs.
func (s *Service) Erase(ctx context.Context, userID string) (Report, error) {
	var rep Report
	if _, err := s.teams.RemoveAccount(ctx, userID); err != nil {
		if errors.Is(err, teams.ErrUserNotFound) {
			return rep, ErrNotFound
		}
		return rep, err
	}
	// every note the person owns, in the bin or not
	rows, err := s.pool.Query(ctx, `SELECT id::text FROM notes WHERE owner_id = $1::uuid AND purged_at IS NULL`, userID)
	if err != nil {
		return rep, err
	}
	var noteIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return rep, err
		}
		noteIDs = append(noteIDs, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return rep, err
	}
	for _, id := range noteIDs {
		purged, err := lifecycle.PurgeForReplay(ctx, s.pool, s.authz, id)
		if err != nil {
			return rep, fmt.Errorf("account: purge note: %w", err)
		}
		if purged {
			rep.Notes++
		}
	}
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		for _, q := range erase {
			if _, err := tx.Exec(ctx, q, userID); err != nil {
				return fmt.Errorf("account: %w", err)
			}
		}
		return nil
	})
	if err != nil {
		return rep, err
	}
	s.audit.Event("account_erased", map[string]string{"user_id": userID})
	return rep, nil
}

// erase runs in one transaction; $1 is the user id.
var erase = []string{
	`DELETE FROM user_items WHERE user_id = $1::uuid`,
	`DELETE FROM push_subscriptions WHERE user_id = $1::uuid`,
	`DELETE FROM push_sent WHERE user_id = $1::uuid`,
	`DELETE FROM push_devices WHERE user_id = $1::uuid`,
	`DELETE FROM email_tokens WHERE user_id = $1::uuid OR email = (SELECT email FROM users WHERE id = $1::uuid)`,
	`DELETE FROM oauth_grants WHERE user_id = $1::uuid`,
	`DELETE FROM oauth_codes WHERE user_id = $1::uuid`,
	`DELETE FROM oauth_requests WHERE user_id = $1::uuid`,
	`DELETE FROM oauth_flows WHERE link_user_id = $1::uuid`,
	`DELETE FROM oauth_identities WHERE user_id = $1::uuid`,
	`DELETE FROM login_codes WHERE user_id = $1::uuid`,
	`DELETE FROM notices WHERE user_id = $1::uuid`,
	`DELETE FROM idempotency_keys WHERE user_id = $1::uuid`,
	`DELETE FROM diagnostic_reports WHERE user_id = $1::uuid`,
	`DELETE FROM ai_usage WHERE user_id = $1::uuid`,
	`DELETE FROM ai_consents WHERE user_id = $1::uuid`,
	// what they gave or were given in shares, and the links they made
	`DELETE FROM shares WHERE recipient_id = $1::uuid OR shared_by = $1::uuid`,
	`DELETE FROM note_links WHERE created_by = $1::uuid`,
	// the comments they wrote on other people's notes go with them (the text is theirs)
	`DELETE FROM note_comments WHERE author_id = $1::uuid`,
	// folders were emptied by the note purge; the rows hold only a name
	`UPDATE folders SET name = '-', deleted_at = coalesce(deleted_at, now()), purged_at = coalesce(purged_at, now()),
	   purge_after = coalesce(purge_after, now()), version = version + 1 WHERE owner_id = $1::uuid AND purged_at IS NULL`,
	// the tombstone: nothing that identifies the person stays on the row
	`UPDATE users SET email = 'erased-' || id::text || '@erased.invalid', username = NULL, password_hash = NULL,
	   disabled_at = coalesce(disabled_at, now()) WHERE id = $1::uuid`,
}
