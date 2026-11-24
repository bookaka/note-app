package attachments

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// BlobStore keeps attachment bytes outside the database, addressed by their SHA-256 (A4). The
// same bytes are stored once however many rows point at them.
type BlobStore interface {
	// Put stores what r yields, at most max bytes (more is ErrTooLarge), and returns its hash and
	// size and the first bytes (for type sniffing).
	Put(ctx context.Context, r io.Reader, max int64) (sum [32]byte, size int64, head []byte, err error)
	// Open opens the blob with that hash.
	Open(sum [32]byte) (*os.File, error)
	// Sweep deletes blobs older than before for which keep returns false.
	Sweep(ctx context.Context, before time.Time, keep func(sum [32]byte) (bool, error)) (int, error)
}

// FSStore is a BlobStore in a directory: <dir>/<hex sha256>, written through <dir>/tmp.
type FSStore struct{ dir string }

// NewFSStore makes the directory (and its tmp directory) if needed.
func NewFSStore(dir string) (*FSStore, error) {
	if err := os.MkdirAll(filepath.Join(dir, "tmp"), 0o700); err != nil {
		return nil, errors.New("attachments: the storage directory cannot be created")
	}
	return &FSStore{dir: dir}, nil
}

const sniffBytes = 3072

// Put streams r into a temporary file while hashing it, then moves it to its content address.
func (s *FSStore) Put(ctx context.Context, r io.Reader, max int64) (sum [32]byte, size int64, head []byte, err error) {
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "tmp"), "up-*")
	if err != nil {
		return sum, 0, nil, err
	}
	defer func() {
		tmp.Close()
		os.Remove(tmp.Name()) // gone after the rename; removed on any failure
	}()
	h := sha256.New()
	headBuf := &limitedBuffer{max: sniffBytes}
	n, err := io.Copy(io.MultiWriter(tmp, h, headBuf), io.LimitReader(contextReader{ctx, r}, max+1))
	if err != nil {
		return sum, 0, nil, err
	}
	if n > max {
		return sum, 0, nil, ErrTooLarge
	}
	if n == 0 {
		return sum, 0, nil, ErrEmpty
	}
	if err := tmp.Sync(); err != nil {
		return sum, 0, nil, err
	}
	if err := tmp.Close(); err != nil {
		return sum, 0, nil, err
	}
	copy(sum[:], h.Sum(nil))
	final := filepath.Join(s.dir, hex.EncodeToString(sum[:]))
	if _, err := os.Stat(final); err == nil {
		// Same bytes already stored. Touch it so a sweep running now does not take it.
		now := time.Now()
		_ = os.Chtimes(final, now, now)
		return sum, n, headBuf.b, nil
	}
	if err := os.Rename(tmp.Name(), final); err != nil {
		return sum, 0, nil, err
	}
	return sum, n, headBuf.b, nil
}

// Open opens a stored blob.
func (s *FSStore) Open(sum [32]byte) (*os.File, error) {
	return os.Open(filepath.Join(s.dir, hex.EncodeToString(sum[:])))
}

var blobName = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Sweep deletes old blobs that keep rejects, and leftover temporary files.
func (s *FSStore) Sweep(ctx context.Context, before time.Time, keep func(sum [32]byte) (bool, error)) (int, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, e := range entries {
		if ctx.Err() != nil {
			return removed, ctx.Err()
		}
		if e.IsDir() || !blobName.MatchString(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil || info.ModTime().After(before) {
			continue
		}
		raw, _ := hex.DecodeString(e.Name())
		var sum [32]byte
		copy(sum[:], raw)
		ok, err := keep(sum)
		if err != nil {
			return removed, err
		}
		if !ok && os.Remove(filepath.Join(s.dir, e.Name())) == nil {
			removed++
		}
	}
	if tmps, err := os.ReadDir(filepath.Join(s.dir, "tmp")); err == nil {
		for _, e := range tmps {
			if info, err := e.Info(); err == nil && info.ModTime().Before(before) {
				_ = os.Remove(filepath.Join(s.dir, "tmp", e.Name()))
			}
		}
	}
	return removed, nil
}

type limitedBuffer struct {
	b   []byte
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if room := l.max - len(l.b); room > 0 {
		if len(p) < room {
			room = len(p)
		}
		l.b = append(l.b, p[:room]...)
	}
	return len(p), nil
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (c contextReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}
