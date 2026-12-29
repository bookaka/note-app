package agent

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"note/api/internal/folders"
	"note/api/internal/mcp"
	"note/api/internal/notes"
	"note/api/internal/permission"
	"note/api/internal/recall"
	"note/api/internal/useritems"
)

// maxNesting bounds the walk up a chain of sub-pages (the app keeps the same bound).
const maxNesting = 100

// pageData is a sub-page link as the app syncs it (an item of kind "page", keyed by the child note).
type pageData struct {
	Parent string `json:"parent"`
}

func pageItem(parent string) json.RawMessage {
	raw, _ := json.Marshal(pageData{Parent: strings.ToLower(parent)})
	return raw
}

// parentOf is the note this one is a sub-page of, or nil.
func (s *Service) parentOf(ctx context.Context, scope permission.Scope, id string) (*string, error) {
	it, err := s.items.Get(ctx, scope, useritems.KindPage, id)
	if errors.Is(err, permission.ErrForbiddenOrMissing) { // no link: a top-level page
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if it.Deleted {
		return nil, nil
	}
	var d pageData
	if json.Unmarshal(it.Data, &d) != nil || d.Parent == "" {
		return nil, nil
	}
	return &d.Parent, nil
}

func (s *Service) ListFolders(ctx context.Context, user string) ([]mcp.Folder, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return nil, mapErr(err)
	}
	ui, err := s.loadItems(ctx, scope)
	if err != nil {
		return nil, mapErr(err)
	}
	var out []mcp.Folder
	cursor := ""
	for len(out) < 2000 {
		page, err := s.folders.List(ctx, scope, 200, cursor)
		if err != nil {
			return nil, mapErr(err)
		}
		for _, f := range page.Items {
			out = append(out, ui.annotateFolder(mcp.Folder{ID: f.ID, Name: f.Name, ParentID: f.ParentID}))
		}
		if page.NextAfter == nil {
			break
		}
		cursor = *page.NextAfter
	}
	sort.SliceStable(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, nil
}

func (s *Service) CreateFolder(ctx context.Context, user, name string, parentID *string) (mcp.Folder, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.Folder{}, mapErr(err)
	}
	reply, err := s.folders.Create(ctx, scope, newUUID(), folders.CreateInput{ID: newUUID(), Name: name, ParentID: parentID})
	if err != nil {
		return mcp.Folder{}, mapErr(err)
	}
	f := reply.Result.Folder
	return mcp.Folder{ID: f.ID, Name: f.Name, ParentID: f.ParentID}, nil
}

func (s *Service) MoveNote(ctx context.Context, user, id string, folderID *string) error {
	scope, err := scopeOf(user)
	if err != nil {
		return mapErr(err)
	}
	n, err := s.notes.Get(ctx, scope, id)
	if err != nil {
		return mapErr(err)
	}
	if n.Access == notes.AccessShared {
		return mcp.InvalidError{Message: "A note shared with the person stays where its owner keeps it."}
	}
	in := notes.PatchInput{BaseVersion: n.Version, FolderID: folderID, ClearFolder: folderID == nil}
	_, err = s.notes.Patch(ctx, scope, n.ID, newUUID(), in)
	return mapErr(err)
}

func (s *Service) NestNote(ctx context.Context, user, id string, parentID *string) error {
	scope, err := scopeOf(user)
	if err != nil {
		return mapErr(err)
	}
	n, err := s.notes.Get(ctx, scope, id)
	if err != nil {
		return mapErr(err)
	}
	if parentID == nil {
		return mapErr(s.items.Delete(ctx, scope, useritems.KindPage, n.ID))
	}
	parent, err := s.notes.Get(ctx, scope, *parentID)
	if err != nil {
		return mapErr(err)
	}
	// no loop: the new parent must not be the note itself or one of its sub-pages
	cur := &parent.ID
	for i := 0; i < maxNesting && cur != nil; i++ {
		if strings.EqualFold(*cur, n.ID) {
			return mcp.InvalidError{Message: "A note cannot go under itself or one of its own sub-pages."}
		}
		if cur, err = s.parentOf(ctx, scope, *cur); err != nil {
			return mapErr(err)
		}
	}
	_, err = s.items.Put(ctx, scope, useritems.KindPage, n.ID, pageItem(parent.ID))
	return mapErr(err)
}

// styleData is a note's or folder's look as the app syncs it (an item of kind "style").
type styleData struct {
	Color string `json:"color"`
	Icon  string `json:"icon"`
}

// userItems is what the person's synced items say about notes and folders: sub-page links, pins
// and styles.
type userItems struct {
	parents map[string]string
	pins    map[string]bool
	styles  map[string]styleData
}

// loadItems reads the person's items once (a few pages for most people).
func (s *Service) loadItems(ctx context.Context, scope permission.Scope) (userItems, error) {
	ui := userItems{parents: map[string]string{}, pins: map[string]bool{}, styles: map[string]styleData{}}
	after := int64(0)
	for pages := 0; pages < 40; pages++ {
		page, err := s.items.List(ctx, scope, after, useritems.MaxPage)
		if err != nil {
			return ui, err
		}
		for _, it := range page.Items {
			if it.Deleted || len(it.Data) == 0 {
				continue
			}
			id := strings.ToLower(it.ID)
			switch it.Kind {
			case useritems.KindPage:
				var d pageData
				if json.Unmarshal(it.Data, &d) == nil && d.Parent != "" {
					ui.parents[id] = strings.ToLower(d.Parent)
				}
			case useritems.KindPin:
				ui.pins[id] = true
			case useritems.KindStyle:
				var d styleData
				if json.Unmarshal(it.Data, &d) == nil {
					ui.styles[id] = d
				}
			}
		}
		if !page.HasMore {
			break
		}
		after = page.Next
	}
	return ui, nil
}

func (ui userItems) annotate(n mcp.NoteInfo) mcp.NoteInfo {
	id := strings.ToLower(n.ID)
	if p, ok := ui.parents[id]; ok {
		n.ParentID = &p
	}
	n.Pinned = ui.pins[id]
	st := ui.styles[id]
	n.Icon, n.Color = st.Icon, st.Color
	return n
}

func (ui userItems) annotateFolder(f mcp.Folder) mcp.Folder {
	st := ui.styles[strings.ToLower(f.ID)]
	f.Icon, f.Color = st.Icon, st.Color
	return f
}

// children are the notes nested directly under a note.
func (ui userItems) children(id string) []string {
	id = strings.ToLower(id)
	var out []string
	for child, parent := range ui.parents {
		if parent == id {
			out = append(out, child)
		}
	}
	sort.Strings(out)
	return out
}

// listFiltered pages through all the person's notes and keeps the ones the filter wants. The cursor
// is the offset into that list.
func (s *Service) listFiltered(ctx context.Context, scope permission.Scope, ui userItems, limit int, cursor string, f mcp.NoteFilter) ([]mcp.NoteInfo, string, error) {
	offset := 0
	if cursor != "" {
		n, err := strconv.Atoi(strings.TrimPrefix(cursor, "o"))
		if err != nil || n < 0 || !strings.HasPrefix(cursor, "o") {
			return nil, "", mcp.InvalidError{Message: "The cursor is not one this server gave."}
		}
		offset = n
	}
	tag := fold(f.Tag)
	var all []mcp.NoteInfo
	after := ""
	for pages := 0; pages < 25; pages++ {
		page, err := s.notes.List(ctx, scope, 200, after)
		if err != nil {
			return nil, "", mapErr(err)
		}
		for _, n := range page.Items {
			ni := ui.annotate(info(n))
			if tag != "" && !hasTag(ni.Tags, tag) {
				continue
			}
			if f.NoFolder && ni.FolderID != nil {
				continue
			}
			if f.FolderID != nil && (ni.FolderID == nil || !strings.EqualFold(*ni.FolderID, *f.FolderID)) {
				continue
			}
			if f.ParentID != nil && (ni.ParentID == nil || !strings.EqualFold(*ni.ParentID, *f.ParentID)) {
				continue
			}
			all = append(all, ni)
		}
		if page.NextAfter == nil {
			break
		}
		after = *page.NextAfter
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].UpdatedAt.After(all[j].UpdatedAt) })
	if offset >= len(all) {
		return nil, "", nil
	}
	end := min(offset+limit, len(all))
	next := ""
	if end < len(all) {
		next = "o" + strconv.Itoa(end)
	}
	return all[offset:end], next, nil
}

func hasTag(tags []string, folded string) bool {
	for _, t := range tags {
		if fold(t) == folded {
			return true
		}
	}
	return false
}

func (s *Service) SearchByMeaning(ctx context.Context, user, query string, limit int) ([]mcp.NoteInfo, string, error) {
	if s.searcher == nil {
		return nil, "", mcp.ErrUnavailable
	}
	scope, err := scopeOf(user)
	if err != nil {
		return nil, "", mapErr(err)
	}
	res, err := s.searcher.Search(ctx, scope, recall.Query{Text: query, Limit: limit})
	if errors.Is(err, recall.ErrInvalid) {
		return nil, "", mcp.InvalidError{Message: "The question is empty or too long."}
	}
	if err != nil {
		return nil, "", mapErr(err)
	}
	out := make([]mcp.NoteInfo, 0, len(res.Hits))
	for _, h := range res.Hits {
		ni := mcp.NoteInfo{ID: h.NoteID, Title: h.Title, Tags: h.Tags, UpdatedAt: h.UpdatedAt}
		if len(h.Passages) > 0 {
			p := h.Passages[0]
			text := strings.Join(strings.Fields(p.Text), " ")
			if r := []rune(text); len(r) > 160 {
				text = string(r[:160])
			}
			if p.Heading != "" {
				text = p.Heading + ": " + text
			}
			ni.Snippet = text
		}
		out = append(out, ni)
	}
	return out, res.Mode, nil
}

// SetStyle gives a note or a folder of the person an icon and/or a color.
func (s *Service) SetStyle(ctx context.Context, user, id, icon, color string) error {
	scope, err := scopeOf(user)
	if err != nil {
		return mapErr(err)
	}
	id = strings.ToLower(strings.TrimSpace(id))
	if _, err := s.notes.Get(ctx, scope, id); err != nil {
		if _, ferr := s.folder(ctx, scope, id); ferr != nil {
			return mapErr(err)
		}
	}
	if icon == "" && color == "" {
		return mapErr(s.items.Delete(ctx, scope, useritems.KindStyle, id))
	}
	if utf8.RuneCountInString(icon) > 8 {
		return mcp.InvalidError{Message: "icon must be one emoji."}
	}
	raw, _ := json.Marshal(styleData{Color: color, Icon: icon})
	_, err = s.items.Put(ctx, scope, useritems.KindStyle, id, raw)
	return mapErr(err)
}

// folder finds one of the person's live folders.
func (s *Service) folder(ctx context.Context, scope permission.Scope, id string) (folders.Folder, error) {
	cursor := ""
	for pages := 0; pages < 20; pages++ {
		page, err := s.folders.List(ctx, scope, 200, cursor)
		if err != nil {
			return folders.Folder{}, err
		}
		for _, f := range page.Items {
			if strings.EqualFold(f.ID, id) {
				return f, nil
			}
		}
		if page.NextAfter == nil {
			break
		}
		cursor = *page.NextAfter
	}
	return folders.Folder{}, mcp.ErrNotFound
}

func (s *Service) UpdateFolder(ctx context.Context, user, id string, p mcp.FolderPatch) (mcp.Folder, error) {
	scope, err := scopeOf(user)
	if err != nil {
		return mcp.Folder{}, mapErr(err)
	}
	f, err := s.folder(ctx, scope, id)
	if err != nil {
		return mcp.Folder{}, mapErr(err)
	}
	reply, err := s.folders.Patch(ctx, scope, f.ID, newUUID(), folders.PatchInput{
		BaseVersion: f.Version, Name: p.Name, ParentID: p.ParentID, ClearParent: p.ToTop,
	})
	if err != nil {
		return mcp.Folder{}, mapErr(err)
	}
	g := reply.Result.Folder
	return mcp.Folder{ID: g.ID, Name: g.Name, ParentID: g.ParentID}, nil
}
