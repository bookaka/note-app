package push

import (
	"context"
	"log/slog"
	"regexp"
	"sync"
	"time"
)

// Phones reaches the phone app when it is closed, through Expo's push service (which passes the
// message on to Google's or Apple's). Two kinds are sent, and neither carries anything a person wrote:
//
//   - a silent wake when a task or a reminder changed on another device, so the phone syncs and sets
//     its own local reminders again (the phone, not the server, rings for a task);
//   - a visible notification when someone mentions the person in a comment, or a deleted note of
//     theirs was edited: only what happened, never the text, the title or who.
type Phones struct {
	store  PhoneStore
	sender PhoneSender
	log    *slog.Logger
	mu     sync.Mutex
	// waiting are the messages the push service took but has not reported on yet, by ticket.
	waiting map[string]ticket
}

type ticket struct {
	token string
	at    time.Time
}

// Phone is one phone to reach, as registered by the app.
type Phone struct {
	Token    string
	Platform string
	Language string
}

// PhoneNotice is a phone with the kind of its newest unread notice.
type PhoneNotice struct {
	Phone
	Kind string
}

// PhoneStore keeps the phones and what each was last told about.
type PhoneStore interface {
	SavePhone(ctx context.Context, userID, sessionID string, p Phone) error
	RemovePhone(ctx context.Context, userID, token string) error
	// Forget drops phones the push service no longer knows.
	Forget(ctx context.Context, tokens []string) error
	// ClaimWakes returns the phones whose person's tasks or reminders changed since they were last
	// woken, and records that they are being woken; a phone is woken at most once per every.
	ClaimWakes(ctx context.Context, every time.Duration) ([]Phone, error)
	// Unclaim makes the phones due again (the wake could not be handed over).
	Unclaim(ctx context.Context, tokens []string) error
	// ClaimNotices returns the phones with unread notices they were not told about, and records them.
	ClaimNotices(ctx context.Context) ([]PhoneNotice, error)
}

// PhoneMessage is one message for the push service.
type PhoneMessage struct {
	To               string            `json:"to"`
	Title            string            `json:"title,omitempty"`
	Body             string            `json:"body,omitempty"`
	Data             map[string]string `json:"data,omitempty"`
	Sound            string            `json:"sound,omitempty"`
	ChannelID        string            `json:"channelId,omitempty"`
	Priority         string            `json:"priority,omitempty"`
	TTL              int               `json:"ttl,omitempty"`
	ContentAvailable bool              `json:"contentAvailable,omitempty"`
}

// Outcome is the push service's answer for one message.
type Outcome struct {
	Ticket string // set when it was taken
	Gone   bool   // the phone removed the app or its permission: forget it
	Err    string // a short code of another failure
}

// PhoneSender hands messages to the push service (at most MaxBatch at a time) and reads what
// became of them.
type PhoneSender interface {
	Send(ctx context.Context, messages []PhoneMessage) ([]Outcome, error)
	Receipts(ctx context.Context, tickets []string) (map[string]Outcome, error)
}

const (
	// MaxBatch is the most messages one request may carry.
	MaxBatch = 100
	// wakeEvery is the shortest time between two wakes of a phone: a person editing a list on the web
	// must not drain the battery of the phone in their pocket.
	wakeEvery = time.Minute
	// receiptAfter is how long the push service takes to know what became of a message.
	receiptAfter = 15 * time.Minute
	maxWaiting   = 10_000
)

// NewPhones returns the service.
func NewPhones(store PhoneStore, sender PhoneSender, log *slog.Logger) *Phones {
	return &Phones{store: store, sender: sender, log: log, waiting: map[string]ticket{}}
}

var expoToken = regexp.MustCompile(`^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,150}\]$`)

// Save registers the phone of a session (again).
func (s *Phones) Save(ctx context.Context, userID, sessionID string, p Phone) error {
	if !expoToken.MatchString(p.Token) || (p.Platform != "android" && p.Platform != "ios") {
		return ErrInvalid
	}
	if p.Language != "vi" {
		p.Language = "en"
	}
	return s.store.SavePhone(ctx, userID, sessionID, p)
}

// Remove forgets a phone of the person.
func (s *Phones) Remove(ctx context.Context, userID, token string) error {
	return s.store.RemovePhone(ctx, userID, token)
}

// noticeText is the visible message for a kind of notice; ok is false for a kind without one.
func noticeText(kind, lang string) (title, body string, ok bool) {
	vi := lang == "vi"
	switch {
	case kind == "mentioned" && vi:
		return "Có người nhắc đến bạn", "Mở calmnote để xem bình luận.", true
	case kind == "mentioned":
		return "Someone mentioned you", "Open calmnote to see the comment.", true
	case kind == "edit_to_deleted_note" && vi:
		return "Một ghi chú đã xóa vừa được sửa", "calmnote đã giữ lại một bản. Mở ứng dụng để xem.", true
	case kind == "edit_to_deleted_note":
		return "A deleted note was edited", "calmnote kept a copy. Open the app to see it.", true
	}
	return "", "", false
}

// Tick sends what is due and returns how many messages the push service took.
func (s *Phones) Tick(ctx context.Context) (int, error) {
	notices, err := s.store.ClaimNotices(ctx)
	if err != nil {
		return 0, err
	}
	var messages []PhoneMessage
	for _, n := range notices {
		title, body, ok := noticeText(n.Kind, n.Language)
		if !ok {
			continue
		}
		messages = append(messages, PhoneMessage{
			To: n.Token, Title: title, Body: body, Data: map[string]string{"kind": "notice"},
			Sound: "default", ChannelID: "reminders", Priority: "high", TTL: 24 * 3600,
		})
	}
	sent, _, err := s.send(ctx, messages)
	if err != nil {
		return sent, err
	}
	wakes, err := s.store.ClaimWakes(ctx, wakeEvery)
	if err != nil {
		return sent, err
	}
	messages = nil
	for _, p := range wakes {
		m := PhoneMessage{To: p.Token, Data: map[string]string{"kind": "sync"}, ContentAvailable: true, Priority: "high", TTL: 24 * 3600}
		if p.Platform == "ios" {
			m.Priority = "normal" // Apple refuses a silent push that asks for more
		}
		messages = append(messages, m)
	}
	n, failed, err := s.send(ctx, messages)
	if len(failed) > 0 {
		if err := s.store.Unclaim(ctx, failed); err != nil {
			return sent + n, err
		}
	}
	return sent + n, err
}

// send hands the messages over in batches. failed holds the phones of batches that never arrived.
func (s *Phones) send(ctx context.Context, messages []PhoneMessage) (sent int, failed []string, err error) {
	for len(messages) > 0 {
		batch := messages[:min(len(messages), MaxBatch)]
		messages = messages[len(batch):]
		out, sendErr := s.sender.Send(ctx, batch)
		if sendErr != nil || len(out) != len(batch) {
			for _, m := range batch {
				failed = append(failed, m.To)
			}
			if sendErr != nil {
				err = sendErr
			}
			continue
		}
		var gone []string
		for i, o := range out {
			switch {
			case o.Gone:
				gone = append(gone, batch[i].To)
			case o.Err != "":
				s.log.Warn("phone push: not taken", "code", o.Err)
			default:
				sent++
				s.remember(o.Ticket, batch[i].To)
			}
		}
		if len(gone) > 0 {
			if e := s.store.Forget(ctx, gone); e != nil {
				return sent, failed, e
			}
		}
	}
	return sent, failed, err
}

func (s *Phones) remember(id, token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id != "" && len(s.waiting) < maxWaiting {
		s.waiting[id] = ticket{token: token, at: time.Now()}
	}
}

// CheckReceipts asks what became of the messages sent a while before now and forgets the phones
// that are gone (most are only found out this way). A restart loses the list: the next message to
// such a phone finds it out again.
func (s *Phones) CheckReceipts(ctx context.Context, now time.Time) error {
	s.mu.Lock()
	ids, tokens := []string{}, map[string]string{}
	for id, t := range s.waiting {
		if now.Sub(t.at) >= receiptAfter && len(ids) < 300 {
			ids, tokens[id] = append(ids, id), t.token
		}
	}
	s.mu.Unlock()
	if len(ids) == 0 {
		return nil
	}
	receipts, err := s.sender.Receipts(ctx, ids)
	if err != nil {
		return err
	}
	var gone []string
	for id, r := range receipts {
		if r.Gone && tokens[id] != "" {
			gone = append(gone, tokens[id])
		} else if r.Err != "" {
			s.log.Warn("phone push: not delivered", "code", r.Err)
		}
	}
	s.mu.Lock()
	for _, id := range ids {
		delete(s.waiting, id) // a missing receipt will not come later either
	}
	s.mu.Unlock()
	if len(gone) == 0 {
		return nil
	}
	return s.store.Forget(ctx, gone)
}

// Run ticks every interval until ctx ends.
func (s *Phones) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			if _, err := s.Tick(ctx); err != nil && ctx.Err() == nil {
				s.log.Warn("phone push: tick failed", "error", errText(err))
			}
			if err := s.CheckReceipts(ctx, now); err != nil && ctx.Err() == nil {
				s.log.Warn("phone push: receipts failed", "error", errText(err))
			}
		}
	}
}
