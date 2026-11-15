package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/hkdf"

	"note/api/internal/apperr"
)

// PGAccounts finds accounts in PostgreSQL. It never returns a disabled account and never creates one.
type PGAccounts struct{ pool *pgxpool.Pool }

// NewPGAccounts returns the PostgreSQL account lookup.
func NewPGAccounts(pool *pgxpool.Pool) *PGAccounts { return &PGAccounts{pool: pool} }

const accountColumns = `id::text, email::text, coalesce(username::text, ''), coalesce(password_hash, '')`

func (a *PGAccounts) one(ctx context.Context, where string, arg any) (*User, error) {
	var u User
	err := a.pool.QueryRow(ctx,
		`SELECT `+accountColumns+` FROM users WHERE disabled_at IS NULL AND `+where, arg).
		Scan(&u.ID, &u.Email, &u.Username, &u.PasswordHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrUserNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

// FindByEmail looks up by email (citext, so case-insensitive). It is the only lookup by a name:
// sign-in and the operator's reset-password take an email, never a username.
func (a *PGAccounts) FindByEmail(ctx context.Context, email string) (*User, error) {
	if email == "" || len(email) > 320 {
		return nil, ErrUserNotFound
	}
	return a.one(ctx, `email = $1`, email)
}

// FindByID looks up by id; a malformed id is "not found".
func (a *PGAccounts) FindByID(ctx context.Context, id string) (*User, error) {
	id, ok := normalizeUUID(id)
	if !ok {
		return nil, ErrUserNotFound
	}
	return a.one(ctx, `id = $1::uuid`, id)
}

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// normalizeUUID lower-cases a uuid and checks its shape, so queries can compare the uuid column
// directly (and use its index) instead of casting the column to text.
func normalizeUUID(id string) (string, bool) {
	id = strings.ToLower(id)
	return id, uuidShape.MatchString(id)
}

// cleanLabel makes a client label safe to store: valid UTF-8, no control characters, at most 64 bytes
// (cut on a character boundary).
func cleanLabel(label string) string {
	label = strings.ToValidUTF8(label, "")
	label = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, label)
	for len(label) > 64 {
		_, size := utf8.DecodeLastRuneInString(label)
		label = label[:len(label)-size]
	}
	return label
}

const (
	// RefreshLifetime is how long a refresh token stays valid after its last use (sliding).
	RefreshLifetime = 90 * 24 * time.Hour
	// SessionCap is the absolute lifetime of a session, however often it is refreshed.
	SessionCap = 365 * 24 * time.Hour
	// RefreshGrace is how long a retired refresh token still answers the pair that replaced it,
	// so an answer lost on the way does not sign the user out. Later reuse ends the session.
	RefreshGrace = 30 * time.Second

	refreshPrefix  = "nr_"
	refreshLen     = len(refreshPrefix) + 43 // base64url of 32 bytes, no padding
	refreshSaltLen = 16
	refreshKeyInfo = "note-api refresh v1"
)

// PGSessions stores sessions in PostgreSQL. A session row keeps SHA-256 of its current refresh
// token and of the previous one, and refresh_retired keeps SHA-256 of every token it retired;
// never a token. The refresh token of rotation n is derived:
//
//	"nr_" + base64url(HMAC-SHA256(refreshKey, sessionID || refresh_salt || n))
//
// with refreshKey = HKDF-SHA256(JWT signing key, info "note-api refresh v1"), sessionID the
// canonical 36-character lower-case text and n an 8-byte big-endian integer. Deriving it needs both
// the server key and the row, so a grace replay can answer the same token without storing it.
type PGSessions struct {
	pool       *pgxpool.Pool
	tokens     *Tokens
	refreshKey []byte
	now        func() time.Time
	mu         sync.Mutex
	hook       func(userID string)
}

// NewPGSessions returns the PostgreSQL session store. signingKey is JWT_SIGNING_KEY (at least 32
// bytes): it signs the access tokens, and a separate sub-key derived from it keys the refresh
// tokens. now is the clock (time.Now in production; tests inject one).
func NewPGSessions(pool *pgxpool.Pool, signingKey []byte, now func() time.Time) (*PGSessions, error) {
	if now == nil {
		now = time.Now
	}
	tokens, err := NewTokens(signingKey, now)
	if err != nil {
		return nil, err
	}
	refreshKey, err := newRefreshKey(signingKey)
	if err != nil {
		return nil, err
	}
	return &PGSessions{pool: pool, tokens: tokens, refreshKey: refreshKey, now: now}, nil
}

// newRefreshKey derives the refresh sub-key from the JWT signing key (HKDF-SHA256, no salt).
func newRefreshKey(signingKey []byte) ([]byte, error) {
	if len(signingKey) < minKeyLen {
		return nil, fmt.Errorf("auth: JWT signing key must be at least %d bytes", minKeyLen)
	}
	key := make([]byte, sha256.Size)
	if _, err := io.ReadFull(hkdf.New(sha256.New, signingKey, nil, []byte(refreshKeyInfo)), key); err != nil {
		return nil, fmt.Errorf("auth: derive refresh key: %w", err)
	}
	return key, nil
}

// deriveRefresh is the refresh token of a session's rotation (see PGSessions).
func deriveRefresh(refreshKey []byte, sessionID string, salt []byte, rotation int) string {
	m := hmac.New(sha256.New, refreshKey)
	m.Write([]byte(sessionID))
	m.Write(salt)
	var n [8]byte
	binary.BigEndian.PutUint64(n[:], uint64(rotation))
	m.Write(n[:])
	return refreshPrefix + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func refreshShapeOK(token string) bool {
	return len(token) == refreshLen && strings.HasPrefix(token, refreshPrefix)
}

// withinGrace reports whether a retired token used at now still gets the pair that replaced it.
func withinGrace(now, rotatedAt time.Time) bool {
	return !rotatedAt.IsZero() && now.Sub(rotatedAt) <= RefreshGrace
}

// slidingExpiry is the refresh expiry after a use at now: 90 days on, but never past the cap.
func slidingExpiry(now, hardExpires time.Time) time.Time {
	if e := now.Add(RefreshLifetime); e.Before(hardExpires) {
		return e
	}
	return hardExpires
}

// newSessionID returns a random (version 4) uuid in canonical lower-case form.
func newSessionID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:]), nil
}

// revokePayload is the RevokeChannel payload: ids only, session_id absent for "every session".
func revokePayload(userID, sessionID string) string {
	m := map[string]string{"user_id": userID}
	if sessionID != "" {
		m["session_id"] = sessionID
	}
	b, _ := json.Marshal(m)
	return string(b)
}

// OnRevokeAll registers a callback run after RevokeAll succeeds. The live gateway uses it to
// close the sockets of the affected user.
func (s *PGSessions) OnRevokeAll(fn func(userID string)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.hook = fn
}

func tokenHash(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

// clock is the store's now in UTC, cut to the microsecond the database keeps.
func (s *PGSessions) clock() time.Time { return s.now().UTC().Truncate(time.Microsecond) }

// Create starts a session for an existing, enabled user and returns its pair once. It is for
// sign-ins that do not check a password (Google); a password sign-in uses CreateForPassword.
func (s *PGSessions) Create(ctx context.Context, userID, label string) (Pair, error) {
	return s.create(ctx, userID, label, nil)
}

// CreateForPassword starts a session for a user who just proved a password, whose stored hash was
// verifiedHash, but only if the account is enabled and its hash is STILL verifiedHash when the
// session row is written; otherwise ErrPasswordChanged and no session. The row is read with
// FOR SHARE, which conflicts with the UPDATE of a password change or reset: a change that has not
// committed yet makes the insert wait and then see the new hash (no session); a change that comes
// later waits for this insert and then ends the new session along with the others. So no sign-in
// that verified an old password can outlive the change.
func (s *PGSessions) CreateForPassword(ctx context.Context, userID, label, verifiedHash string) (Pair, error) {
	return s.create(ctx, userID, label, &verifiedHash)
}

func (s *PGSessions) create(ctx context.Context, userID, label string, verifiedHash *string) (Pair, error) {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return Pair{}, ErrUserNotFound
	}
	id, err := newSessionID()
	if err != nil {
		return Pair{}, err
	}
	salt := make([]byte, refreshSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return Pair{}, err
	}
	now := s.clock()
	access, accessExpires, err := s.tokens.Issue(userID, id)
	if err != nil {
		return Pair{}, err
	}
	refresh := deriveRefresh(s.refreshKey, id, salt, 0)
	refreshExpires, hardExpires := now.Add(RefreshLifetime), now.Add(SessionCap)
	query := `INSERT INTO sessions (id, user_id, created_at, expires_at, client_label,
		                       refresh_hash, refresh_salt, rotation, refresh_expires_at, hard_expires_at)
		 SELECT $1::uuid, id, $3, $4, NULLIF($5, ''), $6, $7, 0, $8, $4
		 FROM users WHERE id = $2::uuid AND disabled_at IS NULL`
	args := []any{id, userID, now, hardExpires, cleanLabel(label), tokenHash(refresh), salt, refreshExpires}
	if verifiedHash != nil {
		query += ` AND password_hash = $9 FOR SHARE`
		args = append(args, *verifiedHash)
	}
	tag, err := s.pool.Exec(ctx, query, args...)
	if err != nil {
		return Pair{}, err
	}
	if tag.RowsAffected() != 1 {
		if verifiedHash != nil {
			return Pair{}, ErrPasswordChanged // the hash changed, or the account was disabled, since the check
		}
		return Pair{}, ErrUserNotFound
	}
	return Pair{AccessToken: access, AccessExpires: accessExpires, RefreshToken: refresh,
		RefreshExpires: refreshExpires, SessionID: id}, nil
}

// Refresh rotates the refresh token in one transaction, holding the session row (SELECT ... FOR
// UPDATE). The session is found by its current refresh hash (rotate), its previous one (grace
// replay within 30 s of the rotation) or any older retired one in refresh_retired. Any retired
// token other than the previous one within its grace ends the session. Two concurrent refreshes
// with the same token rotate once: the second waits for the row, then matches prev_refresh_hash on
// the new row version and gets the grace answer. See Sessions.Refresh for the rules.
func (s *PGSessions) Refresh(ctx context.Context, refreshToken string) (Pair, error) {
	if !refreshShapeOK(refreshToken) {
		return Pair{}, ErrNoSession
	}
	h := tokenHash(refreshToken)
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Pair{}, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var (
		id, userID                            string
		rotation                              int
		salt                                  []byte
		current, previous, revoked, disabled  bool
		rotatedAt, refreshExpires, hardExpire *time.Time
	)
	err = tx.QueryRow(ctx,
		// prev_refresh_hash stays in the condition although refresh_retired holds it too: a refresh
		// waiting on the row lock re-checks the condition on the new row version, and only a column
		// of that row can see the hash the other transaction just retired.
		`SELECT s.id::text, s.user_id::text, s.rotation, s.refresh_salt,
		        coalesce(s.refresh_hash = $1, false), coalesce(s.prev_refresh_hash = $1, false),
		        s.rotated_at, s.refresh_expires_at, s.hard_expires_at, s.revoked_at IS NOT NULL, u.disabled_at IS NOT NULL
		 FROM sessions s JOIN users u ON u.id = s.user_id
		 WHERE s.refresh_hash = $1 OR s.prev_refresh_hash = $1
		    OR s.id = (SELECT session_id FROM refresh_retired WHERE hash = $1)
		 LIMIT 1
		 FOR UPDATE OF s`, h).
		Scan(&id, &userID, &rotation, &salt, &current, &previous, &rotatedAt, &refreshExpires, &hardExpire, &revoked, &disabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return Pair{}, ErrNoSession
	}
	if err != nil {
		return Pair{}, err
	}
	if revoked || disabled || len(salt) != refreshSaltLen || refreshExpires == nil || hardExpire == nil {
		return Pair{}, ErrNoSession
	}
	now := s.clock()
	if !now.Before(*hardExpire) || !now.Before(*refreshExpires) {
		return Pair{}, ErrNoSession
	}
	if !current {
		var rotated time.Time
		if rotatedAt != nil {
			rotated = *rotatedAt
		}
		if !previous || !withinGrace(now, rotated) {
			// A retired token other than the previous one within its grace: treat it as stolen and
			// end the whole session.
			if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = $2 WHERE id = $1::uuid`, id, now); err != nil {
				return Pair{}, err
			}
			if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, RevokeChannel, revokePayload(userID, id)); err != nil {
				return Pair{}, err
			}
			if err := tx.Commit(ctx); err != nil {
				return Pair{}, err
			}
			return Pair{}, ErrNoSession
		}
		// Grace replay: the same refresh token as the rotation answered, a fresh access token.
		access, accessExpires, err := s.tokens.Issue(userID, id)
		if err != nil {
			return Pair{}, err
		}
		return Pair{AccessToken: access, AccessExpires: accessExpires,
			RefreshToken:   deriveRefresh(s.refreshKey, id, salt, rotation),
			RefreshExpires: refreshExpires.UTC(), SessionID: id}, nil
	}
	pair, err := s.rotateTx(ctx, tx, userID, id, h, rotation, salt, hardExpire.UTC(), now)
	if err != nil {
		return Pair{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Pair{}, err
	}
	return pair, nil
}

// rotateTx retires the session's current refresh token (retiring is its hash), stores the next one
// and issues a new access token, inside tx, which the caller commits. The session row must be
// locked by the caller. It is the one rotation both Refresh and ReissueTx use.
func (s *PGSessions) rotateTx(ctx context.Context, tx pgx.Tx, userID, id string, retiring []byte, rotation int,
	salt []byte, hardExpire, now time.Time) (Pair, error) {
	next := rotation + 1
	refresh := deriveRefresh(s.refreshKey, id, salt, next)
	expires := slidingExpiry(now, hardExpire)
	access, accessExpires, err := s.tokens.Issue(userID, id)
	if err != nil {
		return Pair{}, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO refresh_retired (hash, session_id, retired_at) VALUES ($1, $2::uuid, $3)`, retiring, id, now); err != nil {
		return Pair{}, err
	}
	if _, err := tx.Exec(ctx,
		`UPDATE sessions SET prev_refresh_hash = refresh_hash, refresh_hash = $2, rotation = $3,
		        rotated_at = $4, refresh_expires_at = $5
		 WHERE id = $1::uuid`, id, tokenHash(refresh), next, now, expires); err != nil {
		return Pair{}, err
	}
	return Pair{AccessToken: access, AccessExpires: accessExpires, RefreshToken: refresh,
		RefreshExpires: expires, SessionID: id}, nil
}

// ReissueTx rotates THIS session's refresh token inside the caller's transaction, exactly as a
// refresh does (the current token is retired and keeps its 30 s grace; the new expiry is 90 days on,
// never past the cap), and issues a new access token for the same session id. The session row is
// locked (SELECT ... FOR UPDATE) so a concurrent refresh cannot rotate it twice. It commits
// nothing: the new token exists only if the caller's transaction commits. A malformed, unknown,
// revoked, expired or disabled-user session is ErrNoSession.
func (s *PGSessions) ReissueTx(ctx context.Context, tx pgx.Tx, sessionID string) (Pair, error) {
	sessionID, ok := normalizeUUID(sessionID)
	if !ok {
		return Pair{}, ErrNoSession
	}
	var (
		userID                      string
		rotation                    int
		salt, current               []byte
		revoked, disabled           bool
		refreshExpires, hardExpires *time.Time
	)
	err := tx.QueryRow(ctx,
		`SELECT s.user_id::text, s.rotation, s.refresh_salt, s.refresh_hash,
		        s.refresh_expires_at, s.hard_expires_at, s.revoked_at IS NOT NULL, u.disabled_at IS NOT NULL
		 FROM sessions s JOIN users u ON u.id = s.user_id
		 WHERE s.id = $1::uuid
		 FOR UPDATE OF s`, sessionID).
		Scan(&userID, &rotation, &salt, &current, &refreshExpires, &hardExpires, &revoked, &disabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return Pair{}, ErrNoSession
	}
	if err != nil {
		return Pair{}, err
	}
	if revoked || disabled || len(salt) != refreshSaltLen || len(current) == 0 || refreshExpires == nil || hardExpires == nil {
		return Pair{}, ErrNoSession
	}
	now := s.clock()
	if !now.Before(*hardExpires) || !now.Before(*refreshExpires) {
		return Pair{}, ErrNoSession
	}
	return s.rotateTx(ctx, tx, userID, sessionID, current, rotation, salt, hardExpires.UTC(), now)
}

// Alive returns the user of a live session: not revoked, within its refresh window and its cap,
// and its user not disabled. Anything else is apperr.ErrNoSession; any other error is a real
// failure.
func (s *PGSessions) Alive(ctx context.Context, sessionID string) (string, error) {
	sessionID, ok := normalizeUUID(sessionID)
	if !ok {
		return "", apperr.ErrNoSession
	}
	var userID string
	err := s.pool.QueryRow(ctx,
		`SELECT s.user_id::text FROM sessions s JOIN users u ON u.id = s.user_id
		 WHERE s.id = $1::uuid AND s.revoked_at IS NULL AND u.disabled_at IS NULL
		   AND s.refresh_expires_at > $2 AND s.hard_expires_at > $2`,
		sessionID, s.clock()).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", apperr.ErrNoSession
	}
	return userID, err
}

// RevokeChannel is the PostgreSQL notification channel on which every revocation is announced.
// The server listens on it, so a revocation made by another process (the admin CLI) still closes
// the open sockets of the affected user. The payload is JSON with ids only: {"user_id","session_id"};
// session_id is absent when every session of the user was ended. It never contains a token.
const RevokeChannel = "session_revoked"

// Revoke ends one session and announces it. An unknown, malformed or already ended session id is
// not an error and announces nothing.
func (s *PGSessions) Revoke(ctx context.Context, sessionID string) error {
	sessionID, ok := normalizeUUID(sessionID)
	if !ok {
		return nil
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	var userID string
	err = tx.QueryRow(ctx,
		`UPDATE sessions SET revoked_at = $2 WHERE id = $1::uuid AND revoked_at IS NULL
		 RETURNING user_id::text`, sessionID, s.clock()).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // nothing to revoke: unknown, already revoked
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, RevokeChannel, revokePayload(userID, sessionID)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RevokeOthersTx ends every session of the user except keepSessionID inside the caller's
// transaction and announces each ended session by id (PostgreSQL delivers the notifications only
// when that transaction commits), so the kept session's sockets stay open.
func (s *PGSessions) RevokeOthersTx(ctx context.Context, tx pgx.Tx, userID, keepSessionID string) error {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return ErrUserNotFound
	}
	keepSessionID, ok = normalizeUUID(keepSessionID)
	if !ok {
		return ErrNoSession
	}
	rows, err := tx.Query(ctx,
		`UPDATE sessions SET revoked_at = $3
		 WHERE user_id = $1::uuid AND id <> $2::uuid AND revoked_at IS NULL
		 RETURNING id::text`, userID, keepSessionID, s.clock())
	if err != nil {
		return err
	}
	ended, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range ended {
		if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, RevokeChannel, revokePayload(userID, id)); err != nil {
			return err
		}
	}
	return nil
}

// RevokeAllTx ends every session of a user inside the caller's transaction and announces it
// (PostgreSQL delivers the notification only when that transaction commits).
func RevokeAllTx(ctx context.Context, tx pgx.Tx, userID string) error {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return ErrUserNotFound
	}
	if _, err := tx.Exec(ctx,
		`UPDATE sessions SET revoked_at = now() WHERE user_id = $1::uuid AND revoked_at IS NULL`, userID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, RevokeChannel, revokePayload(userID, ""))
	return err
}

// RevokeAll ends every session of a user, announces it, and then runs the registered
// in-process callback.
func (s *PGSessions) RevokeAll(ctx context.Context, userID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if err := RevokeAllTx(ctx, tx, userID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	userID, _ = normalizeUUID(userID)
	s.mu.Lock()
	hook := s.hook
	s.mu.Unlock()
	if hook != nil {
		func() {
			// The sessions are already revoked; a faulty callback must not turn that into an error.
			defer func() { _ = recover() }()
			hook(userID)
		}()
	}
	return nil
}
