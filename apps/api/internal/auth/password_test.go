package auth

import (
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestHashPasswordUsesCost12AndVerifies(t *testing.T) {
	h, err := HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	cost, err := bcrypt.Cost([]byte(h))
	if err != nil || cost != BcryptCost || BcryptCost != 12 {
		t.Fatalf("cost = %d (%v), want 12", cost, err)
	}
	if !CheckPassword(h, "correct horse battery") || CheckPassword(h, "wrong") || CheckPassword("", "x") {
		t.Error("CheckPassword gave a wrong answer")
	}
}

func TestHashPasswordRefusesWhatBcryptWouldTruncate(t *testing.T) {
	if _, err := HashPassword(strings.Repeat("a", 73)); err == nil {
		t.Error("a password over 72 bytes must be refused, not silently truncated")
	}
	if _, err := HashPassword(strings.Repeat("é", 37)); err == nil { // 74 bytes
		t.Error("the limit is in bytes, not characters")
	}
	if _, err := HashPassword(""); err == nil {
		t.Error("an empty password must be refused")
	}
	if _, err := HashPassword(strings.Repeat("a", 72)); err != nil {
		t.Errorf("72 bytes is allowed: %v", err)
	}
}
