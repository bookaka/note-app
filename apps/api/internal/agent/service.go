// Package agent runs what an AI agent asks for (package mcp) as the person who allowed it. Every
// call goes through the same services and permission checks as the app's own requests; nothing here
// reads or writes a note on its own. Notes are written as ordinary edits (Yjs updates), so they merge
// with what the person's devices change at the same time and keep a version in the note's history.
package agent

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode"

	"note/api/internal/bodysync"
	"note/api/internal/folders"
	"note/api/internal/lifecycle"
	"note/api/internal/mcp"
	"note/api/internal/mdnote"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/recall"
	"note/api/internal/useritems"
	"note/api/internal/yjs"
)

// Service implements mcp.Backend.
type Service struct {
	notes     *notes.Service
	folders   *folders.Service
	body      *bodysync.Service
	lifecycle *lifecycle.Service
	items     *useritems.Service
	engine    yjs.Engine
	searcher  *recall.Searcher // nil when search by meaning is off
}

// SetSearcher turns on search by meaning (the server's recall index).
func (s *Service) SetSearcher(r *recall.Searcher) { s.searcher = r }

var _ mcp.Backend = (*Service)(nil)

// New returns the service.
func New(n *notes.Service, f *folders.Service, b *bodysync.Service, l *lifecycle.Service, items *useritems.Service, e yjs.Engine) *Service {
	return &Service{notes: n, folders: f, body: b, lifecycle: l, items: items, engine: e}
}

// Limits of a search: how many notes are looked through, and how long a snippet is.
const (
	searchScanNotes = 120
	snippetRunes    = 80
)

func newUUID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic("agent: no randomness")
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func scopeOf(user string) (permission.Scope, error) { return permission.ScopeFor(user) }

// mapErr turns the services' errors into the ones the endpoint knows. Anything it does not know is
// returned as it is (and the endpoint tells the agent only that something went wrong).
func mapErr(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, permission.ErrForbiddenOrMissing), errors.Is(err, permission.ErrDeleted),
		errors.Is(err, notes.ErrIDUnavailable), errors.Is(err, notes.ErrAlreadyExists):
		return mcp.ErrNotFound
	case errors.Is(err, bodysync.ErrTooLarge), errors.Is(err, mdnote.ErrTooLarge):
		return mcp.ErrTooLarge
	case errors.Is(err, mdnote.ErrSectionNotFound):
		return mcp.ErrSectionNotFound
	case errors.Is(err, notes.ErrInvalid):
		return mcp.InvalidError{Message: notes.Message(err)}
	case errors.Is(err, folders.ErrInvalid):
		return mcp.InvalidError{Message: folders.Message(err)}
	case errors.Is(err, folders.ErrCycle):
		return mcp.InvalidError{Message: "A folder cannot go inside itself or one of its own folders."}
	case errors.Is(err, bodysync.ErrInvalidUpdate), errors.Is(err, mdnote.ErrInvalidState):
		return mcp.InvalidError{Message: "The note's text could not be read or written."}
	case errors.Is(err, useritems.ErrInvalid):
		return mcp.InvalidError{Message: "The task's day, times, reminder or repeat do not fit together (a time needs a day, an end needs a start and comes after it, a reminder needs a start)."}
	}
	return err
}

func info(n notes.Note) mcp.NoteInfo {
	return mcp.NoteInfo{ID: n.ID, Title: n.Title, Tags: n.Tags, FolderID: n.FolderID, Shared: n.Access == notes.AccessShared, UpdatedAt: n.UpdatedAt}
}

// state reads a note's body as one merged state.
func (s *Service) state(ctx context.Context, scope permission.Scope, id string) ([][]byte, error) {
	st, err := s.body.Read(ctx, scope, id)
	if err != nil {
		return nil, err
	}
	return st.Parts(), nil
}

func (s *Service) ReadNote(ctx context.Context, user, id string) (mcp.NoteContent, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.NoteContent{}, mapErr(err)
	}
	n, err := s.notes.Get(ctx, scope, id)
	if err != nil {
		return mcp.NoteContent{}, mapErr(err)
	}
	parts, err := s.state(ctx, scope, n.ID)
	if err != nil {
		return mcp.NoteContent{}, mapErr(err)
	}
	md, err := mdnote.ToMarkdown(parts)
	if err != nil {
		return mcp.NoteContent{}, mapErr(err)
	}
	heads, _ := mdnote.Headings(parts)
	ui, err := s.loadItems(ctx, scope)
	if err != nil {
		return mcp.NoteContent{}, mapErr(err)
	}
	out := mcp.NoteContent{NoteInfo: ui.annotate(info(n)), Markdown: md, Headings: heads, Version: n.Version}
	for _, child := range ui.children(n.ID) {
		if len(out.SubPages) >= 100 {
			break
		}
		if c, err := s.notes.Get(ctx, scope, child); err == nil {
			out.SubPages = append(out.SubPages, info(c))
		}
	}
	sort.SliceStable(out.SubPages, func(i, j int) bool { return out.SubPages[i].Title < out.SubPages[j].Title })
	return out, nil
}

func (s *Service) ListNotes(ctx context.Context, user string, limit int, cursor string, f mcp.NoteFilter) ([]mcp.NoteInfo, string, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return nil, "", mapErr(err)
	}
	ui, err := s.loadItems(ctx, scope)
	if err != nil {
		return nil, "", mapErr(err)
	}
	if f != (mcp.NoteFilter{}) {
		return s.listFiltered(ctx, scope, ui, limit, cursor, f)
	}
	page, err := s.notes.List(ctx, scope, limit, cursor)
	if errors.Is(err, notes.ErrBadCursor) {
		return nil, "", mcp.InvalidError{Message: "The cursor is not one this server gave."}
	}
	if err != nil {
		return nil, "", mapErr(err)
	}
	out := make([]mcp.NoteInfo, len(page.Items))
	for i, n := range page.Items {
		out[i] = ui.annotate(info(n))
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	next := ""
	if page.NextAfter != nil {
		next = *page.NextAfter
	}
	return out, next, nil
}

// fold lower-cases and removes accents, so "sua" finds "Sữa".
func fold(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch r {
		case 'đ':
			b.WriteRune('d')
			continue
		}
		b.WriteRune(r)
	}
	return stripMarks(b.String())
}

func stripMarks(s string) string {
	// decompose the common Vietnamese and Latin letters by hand-free means: drop combining marks
	var b strings.Builder
	for _, r := range normalizeNFD(s) {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func (s *Service) SearchNotes(ctx context.Context, user, query string, limit int) ([]mcp.NoteInfo, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return nil, mapErr(err)
	}
	words := strings.Fields(fold(query))
	if len(words) == 0 {
		return nil, mcp.InvalidError{Message: "query must not be empty."}
	}
	// the person's notes, newest first (at most a few hundred are looked through)
	var all []notes.Note
	cursor := ""
	for len(all) < 400 {
		page, err := s.notes.List(ctx, scope, 200, cursor)
		if err != nil {
			return nil, mapErr(err)
		}
		all = append(all, page.Items...)
		if page.NextAfter == nil {
			break
		}
		cursor = *page.NextAfter
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].UpdatedAt.After(all[j].UpdatedAt) })

	var out []mcp.NoteInfo
	scanned := 0
	for _, n := range all {
		if len(out) >= limit {
			break
		}
		meta := fold(n.Title + " " + strings.Join(n.Tags, " "))
		hit := containsAll(meta, words)
		snippet := ""
		if !hit && scanned < searchScanNotes {
			scanned++
			if text, err := s.plain(ctx, scope, n.ID); err == nil {
				if sn, ok := snippetFor(text, words); ok {
					hit, snippet = true, sn
				}
			}
		}
		if hit {
			ni := info(n)
			ni.Snippet = snippet
			out = append(out, ni)
		}
	}
	return out, nil
}

func (s *Service) plain(ctx context.Context, scope permission.Scope, id string) (string, error) {
	parts, err := s.state(ctx, scope, id)
	if err != nil {
		return "", err
	}
	if len(parts) == 0 {
		return "", nil
	}
	merged, err := s.engine.Merge(parts)
	if err != nil {
		return "", err
	}
	return s.engine.PlainText(merged, mdnote.Fragment)
}

func containsAll(haystack string, words []string) bool {
	for _, w := range words {
		if !strings.Contains(haystack, w) {
			return false
		}
	}
	return true
}

// snippetFor finds the first line that holds every word and shortens it around the match.
func snippetFor(text string, words []string) (string, bool) {
	for _, line := range strings.Split(text, "\n") {
		folded := fold(line)
		if !containsAll(folded, words) {
			continue
		}
		runes := []rune(strings.TrimSpace(line))
		if len(runes) > snippetRunes {
			runes = runes[:snippetRunes]
		}
		return string(runes), true
	}
	// the words may be spread over several lines
	if containsAll(fold(text), words) {
		runes := []rune(strings.TrimSpace(text))
		if len(runes) > snippetRunes {
			runes = runes[:snippetRunes]
		}
		return strings.ReplaceAll(string(runes), "\n", " "), true
	}
	return "", false
}

func (s *Service) CreateNote(ctx context.Context, user string, in mcp.NewNote) (mcp.NoteInfo, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.NoteInfo{}, mapErr(err)
	}
	// write the body first: a note is never created for text that cannot be stored
	update, err := mdnote.ToUpdate(in.Markdown)
	if err != nil {
		return mcp.NoteInfo{}, mapErr(err)
	}
	id := newUUID()
	title, tags := in.Title, in.Tags
	if tags == nil {
		tags = []string{}
	}
	folder := in.FolderID
	if in.ParentID != nil {
		// a sub-page goes where its parent is, as in the app, unless a folder is named
		parent, err := s.notes.Get(ctx, scope, *in.ParentID)
		if err != nil {
			return mcp.NoteInfo{}, mapErr(err)
		}
		if folder == nil {
			folder = parent.FolderID
		}
	}
	reply, err := s.notes.Create(ctx, scope, newUUID(), notes.CreateInput{ID: id, Title: &title, FolderID: folder, Tags: &tags})
	if err != nil {
		return mcp.NoteInfo{}, mapErr(err)
	}
	if _, err := s.body.Append(ctx, scope, id, update, "", ""); err != nil {
		// leave no empty note behind
		_, _ = s.lifecycle.Delete(ctx, scope, id, newUUID(), nil)
		return mcp.NoteInfo{}, mapErr(err)
	}
	if in.ParentID != nil {
		if _, err := s.items.Put(ctx, scope, useritems.KindPage, id, pageItem(*in.ParentID)); err != nil {
			_, _ = s.lifecycle.Delete(ctx, scope, id, newUUID(), nil)
			return mcp.NoteInfo{}, mapErr(err)
		}
	}
	return info(reply.Result.Note), nil
}

func (s *Service) edit(ctx context.Context, user, id string, make func(parts [][]byte) ([]byte, error)) error {
	scope, err := scopeOf(user)
	if err != nil {
		return mapErr(err)
	}
	if _, err := s.notes.Get(ctx, scope, id); err != nil {
		return mapErr(err)
	}
	parts, err := s.state(ctx, scope, id)
	if err != nil {
		return mapErr(err)
	}
	update, err := make(parts)
	if err != nil {
		return mapErr(err)
	}
	if len(update) == 0 {
		return nil
	}
	_, err = s.body.Append(ctx, scope, id, update, "", "")
	return mapErr(err)
}

func (s *Service) AppendToNote(ctx context.Context, user, id, markdown string) error {
	return s.edit(ctx, user, id, func(parts [][]byte) ([]byte, error) { return mdnote.AppendMarkdown(parts, markdown) })
}

func (s *Service) ReplaceSection(ctx context.Context, user, id, heading, markdown string) error {
	return s.edit(ctx, user, id, func(parts [][]byte) ([]byte, error) { return mdnote.ReplaceSection(parts, heading, markdown) })
}

func (s *Service) UpdateNote(ctx context.Context, user, id string, p mcp.NotePatch) error {
	scope, err := scopeOf(user)
	if err != nil {
		return mapErr(err)
	}
	n, err := s.notes.Get(ctx, scope, id)
	if err != nil {
		return mapErr(err)
	}
	if p.Title != nil || p.Tags != nil {
		if _, err := s.notes.Patch(ctx, scope, n.ID, newUUID(), notes.PatchInput{BaseVersion: n.Version, Title: p.Title, Tags: p.Tags}); err != nil {
			return mapErr(err)
		}
	}
	if p.Pinned != nil {
		if *p.Pinned {
			raw, _ := json.Marshal(map[string]int64{"at": time.Now().UnixMilli()}) // the app's pin time, in ms
			_, err = s.items.Put(ctx, scope, useritems.KindPin, n.ID, raw)
		} else {
			err = s.items.Delete(ctx, scope, useritems.KindPin, n.ID)
		}
		return mapErr(err)
	}
	return nil
}

func (s *Service) TrashNote(ctx context.Context, user, id string) error {
	scope, err := scopeOf(user)
	if err != nil {
		return mapErr(err)
	}
	n, err := s.notes.Get(ctx, scope, id)
	if err != nil {
		return mapErr(err)
	}
	if n.Access == notes.AccessShared {
		return mcp.InvalidError{Message: "A note shared with the person can only be removed by its owner."}
	}
	_, err = s.lifecycle.Delete(ctx, scope, n.ID, newUUID(), nil)
	return mapErr(err)
}
