// Package attachments holds the images and files of notes (P6, BR10, R1.AC4, R7.AC4). Who may
// upload or download is decided by the permission module on the note (Write to upload, Read to
// download), so a note's owner and the people it is shared with can, and nobody else. The bytes
// live in a BlobStore; rows here tie (note, attachment id) to a blob.
package attachments

import (
	"context"
	"errors"
	"io"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gabriel-vasile/mimetype"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"note/api/internal/db"
	"note/api/internal/permission"
)

// Limits (BR10).
const (
	MaxImageBytes = 10 << 20
	MaxFileBytes  = 25 << 20
	maxNameChars  = 200
	// SweepGrace is how old an unreferenced blob must be before the sweep deletes it (A7).
	SweepGrace = time.Hour
)

// Errors.
var (
	ErrTooLarge = errors.New("attachments: too large")
	ErrEmpty    = errors.New("attachments: empty")
	ErrConflict = errors.New("attachments: that id holds other bytes")
	ErrQuota    = errors.New("attachments: storage quota exceeded")
)

// imageTypes are the sniffed types shown inline as images. Everything else (SVG included: it can
// carry script) is a file.
var imageTypes = map[string]bool{
	"image/jpeg": true, "image/png": true, "image/gif": true, "image/webp": true,
	"image/heic": true, "image/heif": true,
}

// Attachment is one attachment's metadata.
type Attachment struct {
	ID        string    `json:"id"`
	NoteID    string    `json:"note_id"`
	Kind      string    `json:"kind"`
	Mime      string    `json:"mime"`
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	CreatedAt time.Time `json:"created_at"`
}

// Service is the attachments service.
type Service struct {
	pool  *pgxpool.Pool
	authz *permission.Authorizer
	blobs BlobStore
	quota int64
}

// New returns the service. quota is the most bytes one account may have uploaded (0: 1 GiB).
func New(pool *pgxpool.Pool, authz *permission.Authorizer, blobs BlobStore, quota int64) *Service {
	if quota <= 0 {
		quota = 1 << 30
	}
	return &Service{pool: pool, authz: authz, blobs: blobs, quota: quota}
}

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// CleanName keeps the last path element of a file name, without control characters, at most 200
// characters ("" is allowed).
func CleanName(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = path.Base(strings.TrimSpace(name))
	if name == "." || name == "/" {
		return ""
	}
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == utf8.RuneError {
			return -1
		}
		return r
	}, name)
	for utf8.RuneCountInString(name) > maxNameChars {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	return name
}

const columns = `id::text, note_id::text, kind, mime, name, size, created_at`

func scan(row pgx.Row) (Attachment, error) {
	var a Attachment
	err := row.Scan(&a.ID, &a.NoteID, &a.Kind, &a.Mime, &a.Name, &a.Size, &a.CreatedAt)
	a.CreatedAt = a.CreatedAt.UTC()
	return a, err
}

// Upload stores body as attachment id of the note. The caller must be allowed to write the note
// (checked before the bytes are read, and again when the row is written). The same id with the same
// bytes answers the existing attachment (created=false); with other bytes, ErrConflict.
func (s *Service) Upload(ctx context.Context, scope permission.Scope, noteID, id, name string, body io.Reader) (Attachment, bool, error) {
	if !scope.Valid() {
		return Attachment{}, false, permission.ErrForbiddenOrMissing
	}
	id = strings.ToLower(id)
	if !uuidShape.MatchString(id) {
		return Attachment{}, false, permission.ErrForbiddenOrMissing
	}
	// 1. Permission first: nobody may make the server store bytes for a note they cannot write.
	if err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Write)
		return err
	}); err != nil {
		return Attachment{}, false, err
	}
	// 2. The bytes, hashed and sniffed while they are stored.
	sum, size, head, err := s.blobs.Put(ctx, body, MaxFileBytes)
	if err != nil {
		return Attachment{}, false, err
	}
	mime := mimetype.Detect(head).String()
	if i := strings.IndexByte(mime, ';'); i >= 0 {
		mime = mime[:i]
	}
	kind := "file"
	if imageTypes[mime] {
		kind = "image"
		if size > MaxImageBytes {
			return Attachment{}, false, ErrTooLarge // the blob is swept later
		}
	}
	// 3. The row, under the note's write lock again.
	var out Attachment
	created := false
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Write)
		if err != nil {
			return err
		}
		var existing []byte
		err = tx.QueryRow(ctx, `SELECT sha256 FROM attachments WHERE note_id = $1::uuid AND id = $2::uuid`, g.NoteID(), id).Scan(&existing)
		switch {
		case err == nil:
			if string(existing) != string(sum[:]) {
				return ErrConflict
			}
		case errors.Is(err, pgx.ErrNoRows):
			var used int64
			if err := tx.QueryRow(ctx,
				`SELECT coalesce(sum(size), 0) FROM attachments WHERE uploaded_by = $1::uuid`, scope.Actor()).Scan(&used); err != nil {
				return err
			}
			if used+size > s.quota {
				return ErrQuota
			}
			if _, err := tx.Exec(ctx,
				`INSERT INTO attachments (note_id, id, uploaded_by, kind, mime, name, size, sha256)
				 VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8)`,
				g.NoteID(), id, scope.Actor(), kind, mime, CleanName(name), size, sum[:]); err != nil {
				return err
			}
			created = true
		default:
			return err
		}
		out, err = scan(tx.QueryRow(ctx, `SELECT `+columns+` FROM attachments WHERE note_id = $1::uuid AND id = $2::uuid`, g.NoteID(), id))
		return err
	})
	if err != nil {
		return Attachment{}, false, err
	}
	return out, created, nil
}

// List returns the note's attachments (Read permission), oldest first.
func (s *Service) List(ctx context.Context, scope permission.Scope, noteID string) ([]Attachment, error) {
	var out []Attachment
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT `+columns+` FROM attachments WHERE note_id = $1::uuid ORDER BY created_at, id`, g.NoteID())
		if err != nil {
			return err
		}
		defer rows.Close()
		out = []Attachment{}
		for rows.Next() {
			a, err := scan(rows)
			if err != nil {
				return err
			}
			out = append(out, a)
		}
		return rows.Err()
	})
	return out, err
}

// Open returns an attachment's metadata and its bytes (Read permission on the note). The caller
// closes the reader.
func (s *Service) Open(ctx context.Context, scope permission.Scope, noteID, id string) (Attachment, io.ReadCloser, error) {
	id = strings.ToLower(id)
	if !uuidShape.MatchString(id) || !scope.Valid() {
		return Attachment{}, nil, permission.ErrForbiddenOrMissing
	}
	var a Attachment
	var sum []byte
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		g, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Read)
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT `+columns+`, sha256 FROM attachments WHERE note_id = $1::uuid AND id = $2::uuid`, g.NoteID(), id).
			Scan(&a.ID, &a.NoteID, &a.Kind, &a.Mime, &a.Name, &a.Size, &a.CreatedAt, &sum)
		if errors.Is(err, pgx.ErrNoRows) {
			return permission.ErrForbiddenOrMissing
		}
		return err
	})
	if err != nil {
		return Attachment{}, nil, err
	}
	a.CreatedAt = a.CreatedAt.UTC()
	var key [32]byte
	copy(key[:], sum)
	f, err := s.blobs.Open(ctx, key)
	if err != nil {
		return Attachment{}, nil, err
	}
	return a, f, nil
}

// Sweep deletes stored blobs that no attachment row points at and that are older than the grace
// period (the background job, A7).
func (s *Service) Sweep(ctx context.Context, now time.Time) (int, error) {
	return s.blobs.Sweep(ctx, now.Add(-SweepGrace), func(sum [32]byte) (bool, error) {
		var used bool
		err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM attachments WHERE sha256 = $1)`, sum[:]).Scan(&used)
		return used, err
	})
}
