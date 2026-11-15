package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	"note/api/internal/db"
)

// BcryptCost is the cost used for every password hash.
const BcryptCost = 12

// maxPasswordBytes is bcrypt's input limit. Longer passwords are refused, not silently truncated.
const maxPasswordBytes = 72

// HashPassword returns a bcrypt hash of password.
func HashPassword(password string) (string, error) {
	if password == "" {
		return "", errors.New("auth: the password is empty")
	}
	if len(password) > maxPasswordBytes {
		return "", errors.New("auth: the password is longer than 72 bytes")
	}
	h, err := bcrypt.GenerateFromPassword([]byte(password), BcryptCost)
	if err != nil {
		return "", errors.New("auth: cannot hash the password")
	}
	return string(h), nil
}

// CheckPassword reports whether password matches the stored hash.
func CheckPassword(hash, password string) bool {
	if hash == "" {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// MinPasswordBytes is the shortest password a person may choose.
const MinPasswordBytes = 12

// ValidateNewPassword checks a password someone is choosing: at least 12 bytes, and at most the
// 72 bytes bcrypt reads (a longer one is refused, never silently cut; see HashPassword). The
// message is safe to show and never contains the password.
func ValidateNewPassword(password string) error {
	if len(password) < MinPasswordBytes {
		return fmt.Errorf("The new password must be at least %d bytes.", MinPasswordBytes)
	}
	if len(password) > maxPasswordBytes {
		return fmt.Errorf("The new password must be at most %d bytes.", maxPasswordBytes)
	}
	return nil
}

// ErrPasswordChanged means the stored password was no longer the one the caller checked: another
// change won the race, so the caller's "current password" is not the current one any more.
var ErrPasswordChanged = errors.New("auth: the password changed since it was checked")

// PasswordSessions is the part of Sessions a password change uses.
type PasswordSessions interface {
	RevokeOthersTx(ctx context.Context, tx pgx.Tx, userID, keepSessionID string) error
	ReissueTx(ctx context.Context, tx pgx.Tx, sessionID string) (Pair, error)
}

// ChangePassword replaces a user's password hash and keeps only the session that asked: in ONE
// transaction it stores newHash (only while the stored hash is still oldHash, the one the caller
// verified), ends every other session of the user (announced when the transaction commits) and
// reissues the pair of sessionID (new refresh token, new access token). Any failure rolls all
// three back. ErrPasswordChanged: the stored hash is not oldHash (or the account is disabled);
// ErrNoSession: sessionID is not alive.
func ChangePassword(ctx context.Context, pool *pgxpool.Pool, sessions PasswordSessions, userID, sessionID, oldHash, newHash string) (Pair, error) {
	userID, ok := normalizeUUID(userID)
	if !ok {
		return Pair{}, ErrUserNotFound
	}
	var pair Pair
	err := db.InTx(ctx, pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx,
			`UPDATE users SET password_hash = $3
			 WHERE id = $1::uuid AND disabled_at IS NULL AND password_hash = $2`, userID, oldHash, newHash)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrPasswordChanged
		}
		if err := sessions.RevokeOthersTx(ctx, tx, userID, sessionID); err != nil {
			return err
		}
		pair, err = sessions.ReissueTx(ctx, tx, sessionID)
		return err
	})
	if err != nil {
		return Pair{}, err
	}
	return pair, nil
}
