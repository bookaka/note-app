// Package links makes a note readable through an address: anyone who has the address can read the
// note's title and text (not edit it), until its owner turns the link off, deletes the note, or the
// note is no longer the owner's. The address holds a random token and nothing else.
package links

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"time"

	"note/api/internal/bodysync"
	"note/api/internal/mdnote"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

// ErrNotFound is the one answer for a link that does not exist, was turned off, or whose note is gone.
var ErrNotFound = errors.New("links: not found")

// Link is a note's link.
type Link struct {
	Token     string    `json:"token"`
	CreatedAt time.Time `json:"created_at"`
	// URL is the address to give out, when the server knows where the web version is.
	URL string `json:"url,omitempty"`
}

// Public is what a link shows.
type Public struct {
	Title     string    `json:"title"`
	Markdown  string    `json:"markdown"`
	UpdatedAt time.Time `json:"updated_at"`
}

// Store keeps the links.
type Store interface {
	// Get returns the note's link, if it has one.
	Get(ctx context.Context, noteID string) (Link, bool, error)
	// Create makes the note's link with this token, or returns the one it already has.
	Create(ctx context.Context, noteID, userID, token string) (Link, error)
	// Delete turns the note's link off.
	Delete(ctx context.Context, noteID string) error
	// Find answers which note a token opens and who made the link.
	Find(ctx context.Context, token string) (noteID, createdBy string, ok bool, err error)
}

// NoteReader is the part of the notes service this needs.
type NoteReader interface {
	Get(ctx context.Context, scope permission.Scope, noteID string) (notes.Note, error)
}

// BodyReader is the part of the body service this needs.
type BodyReader interface {
	Read(ctx context.Context, scope permission.Scope, noteID string) (bodysync.State, error)
}

// Service makes, shows and turns off links.
type Service struct {
	store  Store
	notes  NoteReader
	body   BodyReader
	token  func() string
	webURL string
}

// New returns the service.
func New(store Store, n NoteReader, b BodyReader) *Service {
	return &Service{store: store, notes: n, body: b, token: newToken}
}

// SetWebURL says where the web version is served, so a link can carry its whole address.
func (s *Service) SetWebURL(u string) { s.webURL = u }

func (s *Service) withURL(l Link) Link {
	if s.webURL != "" {
		l.URL = s.webURL + "/#/s/" + l.Token
	}
	return l
}

// newToken is 32 random bytes, URL-safe.
func newToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic("links: no randomness")
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// Get returns the note's link, or ErrNotFound when it has none. The caller has checked that the user
// owns the note.
func (s *Service) Get(ctx context.Context, noteID string) (Link, error) {
	l, ok, err := s.store.Get(ctx, noteID)
	if err != nil {
		return Link{}, err
	}
	if !ok {
		return Link{}, ErrNotFound
	}
	return s.withURL(l), nil
}

// Create turns the link on (it returns the same one when it is already on).
func (s *Service) Create(ctx context.Context, userID, noteID string) (Link, error) {
	l, err := s.store.Create(ctx, noteID, userID, s.token())
	return s.withURL(l), err
}

// Delete turns the link off.
func (s *Service) Delete(ctx context.Context, noteID string) error {
	return s.store.Delete(ctx, noteID)
}

// Open reads the note a token opens, as its owner would: the title and the text as Markdown. A note in
// the trash, or one whose link was made by someone who no longer owns it, is not found.
func (s *Service) Open(ctx context.Context, token string) (Public, error) {
	if len(token) < 20 || len(token) > 64 {
		return Public{}, ErrNotFound
	}
	noteID, by, ok, err := s.store.Find(ctx, token)
	if err != nil {
		return Public{}, err
	}
	if !ok {
		return Public{}, ErrNotFound
	}
	scope, err := permission.ScopeFor(by)
	if err != nil {
		return Public{}, ErrNotFound
	}
	n, err := s.notes.Get(ctx, scope, noteID)
	if err != nil || n.Access != notes.AccessOwner {
		return Public{}, ErrNotFound
	}
	st, err := s.body.Read(ctx, scope, noteID)
	if err != nil {
		return Public{}, ErrNotFound
	}
	md, err := mdnote.ToMarkdown(st.Parts())
	if err != nil {
		return Public{}, ErrNotFound
	}
	return Public{Title: n.Title, Markdown: md, UpdatedAt: n.UpdatedAt}, nil
}
