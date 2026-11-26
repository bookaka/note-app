package push

import (
	"context"
	"encoding/json"
	"time"

	"github.com/SherClockHolmes/webpush-go"
	"github.com/jackc/pgx/v5/pgxpool"
	"io"
)

// PGStore is the PostgreSQL store.
type PGStore struct{ pool *pgxpool.Pool }

// NewPGStore returns the store.
func NewPGStore(pool *pgxpool.Pool) *PGStore { return &PGStore{pool: pool} }

func (s *PGStore) Save(ctx context.Context, userID string, sub Subscription) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, time_zone)
		 VALUES ($1::uuid, $2, $3, $4, $5)
		 ON CONFLICT (user_id, endpoint) DO UPDATE
		   SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, time_zone = EXCLUDED.time_zone`,
		userID, sub.Endpoint, sub.P256dh, sub.Auth, sub.TimeZone)
	return err
}

func (s *PGStore) Remove(ctx context.Context, userID, endpoint string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM push_subscriptions WHERE user_id = $1::uuid AND endpoint = $2`, userID, endpoint)
	return err
}

// Subscriptions lists every browser of every person (the scheduler works for all of them).
func (s *PGStore) Subscriptions(ctx context.Context) ([]UserSubscription, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT p.user_id::text, p.endpoint, p.p256dh, p.auth, p.time_zone
		   FROM push_subscriptions p JOIN users u ON u.id = p.user_id
		  WHERE u.disabled_at IS NULL ORDER BY p.created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UserSubscription
	for rows.Next() {
		var u UserSubscription
		if err := rows.Scan(&u.UserID, &u.Endpoint, &u.P256dh, &u.Auth, &u.TimeZone); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func (s *PGStore) Tasks(ctx context.Context, userID string) ([]TaskRow, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id::text, data FROM user_items WHERE user_id = $1::uuid AND kind = 'task' AND NOT deleted`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TaskRow
	for rows.Next() {
		var r TaskRow
		var data json.RawMessage
		if err := rows.Scan(&r.ID, &data); err != nil {
			return nil, err
		}
		r.Data = data
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *PGStore) Claim(ctx context.Context, userID, key string) (bool, error) {
	tag, err := s.pool.Exec(ctx,
		`INSERT INTO push_sent (user_id, key) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING`, userID, key)
	return tag.RowsAffected() == 1, err
}

func (s *PGStore) Prune(ctx context.Context, before time.Time) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM push_sent WHERE sent_at < $1`, before)
	return err
}

// VAPID sends pushes signed with the server's VAPID key.
type VAPID struct {
	Subject    string
	PublicKey  string
	PrivateKey string
}

// Send implements Sender.
func (v VAPID) Send(ctx context.Context, s Subscription, payload []byte) (int, error) {
	res, err := webpush.SendNotificationWithContext(ctx, payload, &webpush.Subscription{
		Endpoint: s.Endpoint,
		Keys:     webpush.Keys{P256dh: s.P256dh, Auth: s.Auth},
	}, &webpush.Options{
		Subscriber:      v.Subject,
		VAPIDPublicKey:  v.PublicKey,
		VAPIDPrivateKey: v.PrivateKey,
		TTL:             300,
		Urgency:         webpush.UrgencyHigh,
	})
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	return res.StatusCode, nil
}
