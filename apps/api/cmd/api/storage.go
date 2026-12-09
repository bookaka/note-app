package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"note/api/internal/attachments"
	"note/api/internal/config"
)

// openBlobStore makes the store for attachment bytes the configuration asks for. With R2 it also
// asks the service once whether the bucket and keys are accepted: a "no" stops the server (a typo
// in the settings should not wait for the first upload), but a service that cannot be reached
// only logs a warning, because notes and tasks work without it and uploads retry on their own.
func openBlobStore(ctx context.Context, cfg config.Config, log *slog.Logger) (attachments.BlobStore, error) {
	if cfg.Attachments.Kind != "r2" {
		return attachments.NewFSStore(cfg.AttachmentsDir)
	}
	store, err := attachments.NewObjectStore(attachments.ObjectConfig{
		Endpoint:        cfg.Attachments.Endpoint,
		Bucket:          cfg.Attachments.Bucket,
		AccessKeyID:     cfg.Attachments.AccessKeyID,
		SecretAccessKey: cfg.Attachments.SecretAccessKey,
	}, filepath.Join(cfg.AttachmentsDir, "tmp"))
	if err != nil {
		return nil, err
	}
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := store.Check(checkCtx); err != nil {
		if errors.Is(err, attachments.ErrStoreMisconfigured) {
			return nil, err
		}
		log.Warn("the attachment bucket could not be reached at start; uploads fail until it can", "error_class", fmt.Sprintf("%T", err))
	}
	return store, nil
}

// runStorageCheck is "api admin storage-check": it uploads a small file of its own to the
// configured store, reads it back, and deletes it, so the keys can be tried on their own
// before the server is started. It needs no database. Nothing it prints holds a key.
func runStorageCheck(args []string, stdout, stderr io.Writer) int {
	fail := func(err error) int {
		fmt.Fprintln(stderr, "error:", err)
		return 1
	}
	if len(args) > 0 {
		fmt.Fprintln(stderr, "usage: api admin storage-check")
		return 2
	}
	set, err := config.LoadAttachmentStore(os.Getenv)
	if err != nil {
		fmt.Fprintf(stderr, "configuration error:\n%v\n", err)
		return 2
	}
	dir := strings.TrimSpace(os.Getenv("ATTACHMENTS_DIR"))
	if dir == "" {
		dir = "data/attachments"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cfg := config.Config{AttachmentsDir: dir, Attachments: set}
	log := slog.New(slog.NewTextHandler(stderr, nil))
	store, err := openBlobStore(ctx, cfg, log)
	if err != nil {
		return fail(fmt.Errorf("the store is not usable: %w", err))
	}
	fmt.Fprintf(stdout, "store: %s", set.Kind)
	if set.Kind == "r2" {
		fmt.Fprintf(stdout, " (bucket %q)", set.Bucket)
	}
	fmt.Fprintln(stdout)

	nonce := make([]byte, 8)
	_, _ = rand.Read(nonce)
	body := []byte("calmnote storage check " + hex.EncodeToString(nonce))
	sum, size, _, err := store.Put(ctx, strings.NewReader(string(body)), 1<<20)
	if err != nil {
		return fail(fmt.Errorf("could not store a test file: %w", err))
	}
	fmt.Fprintf(stdout, "stored a test file of %d bytes\n", size)
	r, err := store.Open(ctx, sum)
	if err != nil {
		return fail(fmt.Errorf("could not read the test file back: %w", err))
	}
	got, err := io.ReadAll(r)
	r.Close()
	if err != nil || string(got) != string(body) {
		return fail(errors.New("the test file came back different"))
	}
	fmt.Fprintln(stdout, "read it back: identical")
	// Remove only the test file: everything else is kept, whatever its age.
	if _, err := store.Sweep(ctx, time.Now().Add(time.Minute), func(s [32]byte) (bool, error) { return s != sum, nil }); err != nil {
		return fail(fmt.Errorf("could not delete the test file: %w", err))
	}
	if _, err := store.Open(ctx, sum); err == nil {
		return fail(errors.New("the test file is still there after the delete"))
	}
	fmt.Fprintln(stdout, "deleted it: the store works")
	return 0
}
