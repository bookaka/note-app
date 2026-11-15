//go:build e2e

// Command e2edb makes and removes the throwaway database of the sync end-to-end run
// (scripts/sync-e2e.mjs). It is built only with the e2e tag and never ships.
//
//	e2edb create      prints the URL of a new, empty database on stdout
//	e2edb drop <url>  drops that database
//
// The admin connection comes from TEST_DATABASE_ADMIN_URL (the same as the Go integration tests);
// nothing secret is printed except the new database's URL, which the script keeps in memory.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "e2edb:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	admin := os.Getenv("TEST_DATABASE_ADMIN_URL")
	if admin == "" {
		return errors.New("TEST_DATABASE_ADMIN_URL is not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return errors.New("cannot reach the admin database")
	}
	defer conn.Close(ctx)
	switch {
	case len(args) == 1 && args[0] == "create":
		b := make([]byte, 6)
		if _, err := rand.Read(b); err != nil {
			return err
		}
		name := "note_e2e_" + hex.EncodeToString(b)
		if _, err := conn.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{name}.Sanitize()); err != nil {
			return errors.New("cannot create the database")
		}
		u, err := withDatabase(admin, name)
		if err != nil {
			return err
		}
		fmt.Println(u)
		return nil
	case len(args) == 2 && args[0] == "drop":
		u, err := url.Parse(args[1])
		if err != nil {
			return errors.New("not a database URL")
		}
		name := strings.TrimPrefix(u.Path, "/")
		if !strings.HasPrefix(name, "note_e2e_") {
			return errors.New("refusing to drop a database this tool did not make")
		}
		if _, err := conn.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)"); err != nil {
			return errors.New("cannot drop the database")
		}
		return nil
	default:
		return errors.New("usage: e2edb create | e2edb drop <url>")
	}
}

func withDatabase(raw, name string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", errors.New("TEST_DATABASE_ADMIN_URL is not a URL")
	}
	u.Path = "/" + name
	return u.String(), nil
}
