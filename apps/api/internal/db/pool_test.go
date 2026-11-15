package db

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestOpenErrorsNeverContainTheConnectionString(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, url := range []string{
		"postgres://user:hunter2@127.0.0.1:1/note?sslmode=disable&connect_timeout=1",
		"not a url with hunter2 inside",
	} {
		_, err := Open(ctx, url)
		if err == nil {
			t.Fatalf("expected an error for %q", url)
		}
		if strings.Contains(err.Error(), "hunter2") {
			t.Fatalf("error leaked the password: %v", err)
		}
	}
}
