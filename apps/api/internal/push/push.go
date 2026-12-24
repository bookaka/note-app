package push

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"
)

// Subscription is one browser's address for pushes.
type Subscription struct {
	Endpoint string
	P256dh   string
	Auth     string
	TimeZone string
}

// UserSubscription is a subscription with the person it belongs to.
type UserSubscription struct {
	UserID string
	Subscription
}

// TaskRow is a task item as stored.
type TaskRow struct {
	ID   string
	Data []byte
}

// Store is where subscriptions, tasks and the record of sent reminders live.
type Store interface {
	Save(ctx context.Context, userID string, s Subscription) error
	Remove(ctx context.Context, userID, endpoint string) error
	Subscriptions(ctx context.Context) ([]UserSubscription, error)
	Tasks(ctx context.Context, userID string) ([]TaskRow, error)
	// Claim records that a reminder is being sent; false when it was already sent.
	Claim(ctx context.Context, userID, key string) (bool, error)
	Prune(ctx context.Context, before time.Time) error
}

// Sender delivers one push; the status is the push service's answer (0 when it did not answer).
type Sender interface {
	Send(ctx context.Context, s Subscription, payload []byte) (int, error)
}

// ErrInvalid means a subscription that cannot be used.
var ErrInvalid = errors.New("push: invalid subscription")

// Service saves subscriptions and sends the reminders that are due.
type Service struct {
	store     Store
	sender    Sender
	publicKey string
	log       *slog.Logger
}

// New returns the service; publicKey is the VAPID public key the browsers subscribe with.
func New(store Store, sender Sender, publicKey string, log *slog.Logger) *Service {
	return &Service{store: store, sender: sender, publicKey: publicKey, log: log}
}

// PublicKey is the VAPID public key (URL-safe base64).
func (s *Service) PublicKey() string { return s.publicKey }

// Save validates and stores a browser's subscription (replacing one with the same address).
func (s *Service) Save(ctx context.Context, userID string, sub Subscription) error {
	u, err := url.Parse(sub.Endpoint)
	if err != nil || u.Scheme != "https" || u.Host == "" || len(sub.Endpoint) > 2048 {
		return ErrInvalid
	}
	if sub.P256dh == "" || sub.Auth == "" || len(sub.P256dh) > 200 || len(sub.Auth) > 100 {
		return ErrInvalid
	}
	if sub.TimeZone == "" {
		sub.TimeZone = "UTC"
	}
	if _, err := time.LoadLocation(sub.TimeZone); err != nil || len(sub.TimeZone) > 64 {
		return ErrInvalid
	}
	return s.store.Save(ctx, userID, sub)
}

// Remove forgets a browser's subscription.
func (s *Service) Remove(ctx context.Context, userID, endpoint string) error {
	return s.store.Remove(ctx, userID, endpoint)
}

type payload struct {
	Title string `json:"title"`
	Body  string `json:"body,omitempty"`
	Tag   string `json:"tag"`
}

// Tick sends the reminders that are due at now to every browser of the people they belong to, and
// returns how many pushes it sent.
func (s *Service) Tick(ctx context.Context, now time.Time) (int, error) {
	subs, err := s.store.Subscriptions(ctx)
	if err != nil {
		return 0, err
	}
	byUser := map[string][]UserSubscription{}
	for _, sub := range subs {
		byUser[sub.UserID] = append(byUser[sub.UserID], sub)
	}
	sent := 0
	for user, list := range byUser {
		rows, err := s.store.Tasks(ctx, user)
		if err != nil {
			return sent, err
		}
		// A person's tasks are read in one time zone: the one of their newest browser would be best,
		// but the zones of a person's browsers are the same in practice; the first is used.
		loc, err := time.LoadLocation(list[0].TimeZone)
		if err != nil {
			loc = time.UTC
		}
		local := now.In(loc)
		for _, row := range rows {
			task, ok := ParseTask(row.Data)
			if !ok {
				continue
			}
			key, due := Due(row.ID, task, local)
			if !due {
				continue
			}
			first, err := s.store.Claim(ctx, user, key)
			if err != nil {
				return sent, err
			}
			if !first {
				continue
			}
			body := ""
			if task.Start != nil {
				body = fmt.Sprintf("%02d:%02d", *task.Start/60, *task.Start%60)
				// a reminder that comes on an earlier day says which day the task is on
				if day := key[strings.LastIndex(key, ":")+1:]; day != local.Format("2006-01-02") {
					body = day + " " + body
				}
			}
			raw := marshal(payload{Title: task.Title, Body: body, Tag: key})
			for _, sub := range list {
				status, err := s.sender.Send(ctx, sub.Subscription, raw)
				switch {
				case status == 404 || status == 410:
					// the browser forgot this subscription: it is gone for good
					_ = s.store.Remove(ctx, user, sub.Endpoint)
				case err != nil || status >= 300:
					s.log.Warn("push: not delivered", "status", status, "error", errText(err))
				default:
					sent++
				}
			}
		}
	}
	return sent, nil
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return strings.ReplaceAll(err.Error(), "\n", " ")
}

// Run ticks every interval until ctx ends, and forgets old records once a day.
func (s *Service) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	lastPrune := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			if _, err := s.Tick(ctx, now); err != nil && ctx.Err() == nil {
				s.log.Warn("push: tick failed", "error", errText(err))
			}
			if now.Sub(lastPrune) > 24*time.Hour {
				lastPrune = now
				_ = s.store.Prune(ctx, now.Add(-48*time.Hour))
			}
		}
	}
}

func marshal(p payload) []byte {
	b, _ := json.Marshal(p)
	return b
}
