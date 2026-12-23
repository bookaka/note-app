// Package signup lets a person create an account or choose a new password with a link sent to their
// email address. The address is proven before an account exists, and the answer to a request never
// says whether an address has an account: the lookup and the email happen after the answer.
package signup

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/audit"
	"note/api/internal/auth"
	"note/api/internal/db"
	"note/api/internal/mail"
)

// How long a link works. A reset link opens an existing account, so it lives shorter.
const (
	SignUpTTL = 24 * time.Hour
	ResetTTL  = time.Hour
)

// maxSending is how many emails may be on their way at once; more requests are refused.
const maxSending = 8

var (
	// ErrInvalidEmail means the text is not an email address.
	ErrInvalidEmail = errors.New("signup: the email address is not valid")
	// ErrLinkInvalid means an unknown, used or expired link (not told apart).
	ErrLinkInvalid = errors.New("signup: the link is not valid")
	// ErrBusy means too many emails are being sent right now.
	ErrBusy = errors.New("signup: too many emails at once")
	// ErrClosed means this server does not take sign-ups.
	ErrClosed = errors.New("signup: sign-up is closed")
)

// WeakPassword is a refused new password; its text is for the person.
type WeakPassword struct{ msg string }

func (e WeakPassword) Error() string { return e.msg }

// Service sends the links and acts on them.
type Service struct {
	pool   *pgxpool.Pool
	sender mail.Sender
	webURL string
	open   bool
	audit  *audit.Logger
	log    *slog.Logger
	slots  chan struct{}
	wg     sync.WaitGroup
}

// New returns the service. webURL is where the web version is served (the links open it); open says
// whether anyone may create an account (the password reset works either way).
func New(pool *pgxpool.Pool, sender mail.Sender, webURL string, open bool, auditLog *audit.Logger, log *slog.Logger) *Service {
	return &Service{pool: pool, sender: sender, webURL: strings.TrimRight(webURL, "/"), open: open,
		audit: auditLog, log: log, slots: make(chan struct{}, maxSending)}
}

// Open says whether anyone may create an account.
func (s *Service) Open() bool { return s.open }

// Wait blocks until the emails on their way are sent (shutdown and tests).
func (s *Service) Wait() { s.wg.Wait() }

func cleanEmail(email string) (string, bool) {
	email = strings.TrimSpace(email)
	return email, auth.ValidEmail(email) && mail.ValidAddress(email)
}

// background runs fn after the answer is given, so its duration and its outcome tell the caller
// nothing about the address. It does not end with the request.
func (s *Service) background(what string, fn func(ctx context.Context) error) error {
	select {
	case s.slots <- struct{}{}:
	default:
		return ErrBusy
	}
	s.wg.Add(1)
	go func() {
		defer func() { <-s.slots; s.wg.Done() }()
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := fn(ctx); err != nil {
			// The mail server's text may repeat the address: only the step that failed is logged.
			step, _, _ := strings.Cut(strings.TrimPrefix(err.Error(), "mail: "), ":")
			s.log.Error("email not sent", "what", what, "step", step, "error_type", fmt.Sprintf("%T", errors.Unwrap(err)))
		}
	}()
	return nil
}

// RequestSignUp emails a link that creates an account for the address. A person who has an account
// already is told so by email. auth.ErrAccountLimit is answered at once: it is about the server.
func (s *Service) RequestSignUp(ctx context.Context, email, lang string) error {
	if !s.open {
		return ErrClosed
	}
	email, ok := cleanEmail(email)
	if !ok {
		return ErrInvalidEmail
	}
	if err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error { return auth.AccountRoomTx(ctx, tx) }); err != nil {
		return err
	}
	return s.background("sign_up", func(ctx context.Context) error {
		var enabled bool
		err := s.pool.QueryRow(ctx, `SELECT disabled_at IS NULL FROM users WHERE email = $1`, email).Scan(&enabled)
		switch {
		case err == nil && enabled:
			return s.sender.Send(ctx, existsMail(lang, email, s.webURL))
		case err == nil:
			return nil // a disabled account: nothing to offer
		case !errors.Is(err, pgx.ErrNoRows):
			return err
		}
		token, err := s.issue(ctx, "sign_up", email, nil, SignUpTTL)
		if err != nil {
			return err
		}
		return s.sender.Send(ctx, signUpMail(lang, email, s.webURL+"/#/confirm/"+token))
	})
}

// RequestReset emails a link to choose a new password. An address without an account gets nothing.
func (s *Service) RequestReset(_ context.Context, email, lang string) error {
	email, ok := cleanEmail(email)
	if !ok {
		return ErrInvalidEmail
	}
	return s.background("reset", func(ctx context.Context) error {
		var userID, stored string
		err := s.pool.QueryRow(ctx,
			`SELECT id::text, email::text FROM users WHERE email = $1 AND disabled_at IS NULL`, email).Scan(&userID, &stored)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if !mail.ValidAddress(stored) {
			return nil
		}
		token, err := s.issue(ctx, "reset", stored, &userID, ResetTTL)
		if err != nil {
			return err
		}
		return s.sender.Send(ctx, resetMail(lang, stored, s.webURL+"/#/reset/"+token))
	})
}

// issue stores a new link's hash and returns its secret. Earlier links keep working until they
// expire, so nobody can break a person's link by asking for another one.
func (s *Service) issue(ctx context.Context, purpose, email string, userID *string, ttl time.Duration) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	hash := sha256.Sum256([]byte(token))
	_, err := s.pool.Exec(ctx,
		`INSERT INTO email_tokens (token_hash, purpose, email, user_id, expires_at)
		 VALUES ($1, $2, $3, $4::uuid, now() + $5::interval)`,
		hash[:], purpose, email, userID, ttl)
	return token, err
}

func hashToken(token string) ([]byte, bool) {
	if len(token) != 43 { // 32 bytes in base64
		return nil, false
	}
	h := sha256.Sum256([]byte(token))
	return h[:], true
}

// prepare checks the link and the password before the slow hash; the link is taken again in the
// transaction that uses it.
func (s *Service) prepare(ctx context.Context, purpose, token, password string) (hash []byte, passwordHash string, err error) {
	hash, ok := hashToken(token)
	if !ok {
		return nil, "", ErrLinkInvalid
	}
	var live bool
	if err := s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM email_tokens WHERE token_hash = $1 AND purpose = $2 AND expires_at > now())`,
		hash, purpose).Scan(&live); err != nil {
		return nil, "", err
	}
	if !live {
		return nil, "", ErrLinkInvalid
	}
	if err := auth.ValidateNewPassword(password); err != nil {
		return nil, "", WeakPassword{err.Error()}
	}
	passwordHash, err = auth.HashPassword(password)
	return hash, passwordHash, err
}

// ConfirmSignUp creates the account of a sign-up link and returns its id. A refusal (weak password,
// no room on the server) leaves the link usable. auth.ErrAccountExists and auth.ErrAccountLimit
// are also returned.
func (s *Service) ConfirmSignUp(ctx context.Context, token, password string) (string, error) {
	if !s.open {
		return "", ErrClosed
	}
	hash, passwordHash, err := s.prepare(ctx, "sign_up", token, password)
	if err != nil {
		return "", err
	}
	var userID string
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var email string
		err := tx.QueryRow(ctx,
			`SELECT email::text FROM email_tokens WHERE token_hash = $1 AND purpose = 'sign_up' AND expires_at > now() FOR UPDATE`,
			hash).Scan(&email)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrLinkInvalid
		}
		if err != nil {
			return err
		}
		if userID, err = auth.CreateUserTx(ctx, tx, email, passwordHash); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM email_tokens WHERE email = $1 AND purpose = 'sign_up'`, email)
		return err
	})
	if err != nil {
		return "", err
	}
	s.audit.Event("account_created", map[string]string{"user_id": userID, "actor": "sign_up"})
	return userID, nil
}

// ConfirmReset sets the new password of a reset link's account, ends every session of it and uses
// up its links, all in one transaction. It returns the account's id and email.
func (s *Service) ConfirmReset(ctx context.Context, token, password string) (userID, email string, err error) {
	hash, passwordHash, err := s.prepare(ctx, "reset", token, password)
	if err != nil {
		return "", "", err
	}
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx,
			`SELECT u.id::text, u.email::text FROM email_tokens t JOIN users u ON u.id = t.user_id
			  WHERE t.token_hash = $1 AND t.purpose = 'reset' AND t.expires_at > now() AND u.disabled_at IS NULL
			  FOR UPDATE`, hash).Scan(&userID, &email)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrLinkInvalid
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2 WHERE id = $1::uuid`, userID, passwordHash); err != nil {
			return err
		}
		if err := auth.RevokeAllTx(ctx, tx, userID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM email_tokens WHERE user_id = $1::uuid`, userID)
		return err
	})
	if err != nil {
		return "", "", err
	}
	s.audit.Event("password_reset", map[string]string{"user_id": userID, "actor": "email"})
	return userID, email, nil
}

// DeleteExpired removes links past their time.
func (s *Service) DeleteExpired(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, `DELETE FROM email_tokens WHERE expires_at <= now()`)
	return tag.RowsAffected(), err
}
