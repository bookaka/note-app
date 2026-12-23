package push

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// A phone counts only while the session that registered it is alive and its account enabled.
const livePhone = `EXISTS (SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
	WHERE s.id = d.session_id AND s.revoked_at IS NULL AND s.expires_at > now() AND u.disabled_at IS NULL)`

// SavePhone implements PhoneStore. The app registers while it is open, so it is up to date: nothing
// that happened before is announced. A phone that changed accounts moves to the new one.
func (s *PGStore) SavePhone(ctx context.Context, userID, sessionID string, p Phone) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO push_devices (token, user_id, session_id, platform, language, item_seq, woken_at)
		 VALUES ($1, $2::uuid, $3::uuid, $4, $5,
		         (SELECT coalesce(max(seq), 0) FROM user_items WHERE user_id = $2::uuid), now() - interval '1 day')
		 ON CONFLICT (token) DO UPDATE
		   SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id, platform = EXCLUDED.platform,
		       language = EXCLUDED.language, item_seq = EXCLUDED.item_seq, notice_at = now()`,
		p.Token, userID, sessionID, p.Platform, p.Language)
	return err
}

// RemovePhone implements PhoneStore.
func (s *PGStore) RemovePhone(ctx context.Context, userID, token string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM push_devices WHERE user_id = $1::uuid AND token = $2`, userID, token)
	return err
}

// Forget implements PhoneStore.
func (s *PGStore) Forget(ctx context.Context, tokens []string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM push_devices WHERE token = ANY($1)`, tokens)
	return err
}

// ClaimWakes implements PhoneStore. The update is the claim: with several servers each phone is
// returned to one of them.
func (s *PGStore) ClaimWakes(ctx context.Context, every time.Duration) ([]Phone, error) {
	rows, err := s.pool.Query(ctx,
		`UPDATE push_devices d SET item_seq = m.seq, woken_at = now()
		   FROM (SELECT p.user_id, max(i.seq) AS seq
		           FROM (SELECT user_id, min(item_seq) AS after FROM push_devices GROUP BY user_id) p
		           JOIN user_items i ON i.user_id = p.user_id AND i.seq > p.after AND i.kind IN ('task', 'reminder', 'done')
		          GROUP BY p.user_id) m
		  WHERE d.user_id = m.user_id AND d.item_seq < m.seq AND d.woken_at <= now() - $1::interval AND `+livePhone+`
		  RETURNING d.token, d.platform, d.language`, every)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Phone])
}

// Unclaim implements PhoneStore.
func (s *PGStore) Unclaim(ctx context.Context, tokens []string) error {
	_, err := s.pool.Exec(ctx, `UPDATE push_devices SET item_seq = 0 WHERE token = ANY($1)`, tokens)
	return err
}

// ClaimNotices implements PhoneStore.
func (s *PGStore) ClaimNotices(ctx context.Context) ([]PhoneNotice, error) {
	rows, err := s.pool.Query(ctx,
		`UPDATE push_devices d SET notice_at = n.created_at
		   FROM (SELECT DISTINCT ON (user_id) user_id, kind, created_at FROM notices
		          WHERE read_at IS NULL AND user_id IN (SELECT user_id FROM push_devices)
		          ORDER BY user_id, created_at DESC) n
		  WHERE d.user_id = n.user_id AND d.notice_at < n.created_at AND `+livePhone+`
		  RETURNING d.token, d.platform, d.language, n.kind`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []PhoneNotice
	for rows.Next() {
		var p PhoneNotice
		if err := rows.Scan(&p.Token, &p.Platform, &p.Language, &p.Kind); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
