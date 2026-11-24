package notes

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"

	"note/api/internal/changelog"
	"note/api/internal/folders"
	"note/api/internal/permission"
)

// Change is one feed row. An upsert carries the note or folder as it is now (which may be newer
// than Version) while it is live; a tombstone carries it while it is in the trash (with
// deleted_at, purge_after and deleted_with, so other devices can show the trash); it is nil when
// the item has since left that state, and on the other kinds. A note row (Entity "note") names NoteID and is sent with "note"; a folder row (Entity
// "folder") names FolderID and is sent with "folder" instead (see MarshalJSON).
type Change struct {
	Seq      int64
	Entity   string
	Kind     string
	NoteID   string
	FolderID string
	Version  int64
	Note     *Note
	Folder   *folders.Folder
}

type changeBase struct {
	Seq      int64  `json:"seq"`
	Entity   string `json:"entity"`
	Kind     string `json:"kind"`
	NoteID   string `json:"note_id,omitempty"`
	FolderID string `json:"folder_id,omitempty"`
	Version  int64  `json:"version"`
}

// MarshalJSON writes a note row with "note" (null or the note) and no "folder", and a folder row
// with "folder" (null or the folder) and no "note".
func (c Change) MarshalJSON() ([]byte, error) {
	base := changeBase{Seq: c.Seq, Entity: c.Entity, Kind: c.Kind, NoteID: c.NoteID, FolderID: c.FolderID, Version: c.Version}
	if c.Entity == changelog.EntityFolder {
		return json.Marshal(struct {
			changeBase
			Folder *folders.Folder `json:"folder"`
		}{base, c.Folder})
	}
	return json.Marshal(struct {
		changeBase
		Note *Note `json:"note"`
	}{base, c.Note})
}

// ChangePage is one page of the feed.
type ChangePage struct {
	Changes    []Change `json:"changes"`
	NextCursor int64    `json:"next_cursor"`
	HasMore    bool     `json:"has_more"`
}

// Changes returns the scope's feed after cursor. The rows and the notes and folders they point to
// are read in one snapshot, and only the caller's own rows, notes and folders are ever read.
func (s *Service) Changes(ctx context.Context, scope permission.Scope, cursor int64, limit int) (ChangePage, error) {
	if !scope.Valid() {
		return ChangePage{}, permission.ErrForbiddenOrMissing
	}
	if cursor < 0 || limit < 1 || limit > changelog.MaxLimit {
		return ChangePage{}, invalid("cursor or limit is out of range")
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return ChangePage{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if _, err := tx.Exec(ctx, `SET LOCAL statement_timeout = '10s'`); err != nil {
		return ChangePage{}, err
	}
	rows, more, err := changelog.List(ctx, tx, scope.Actor(), cursor, limit)
	if err != nil {
		return ChangePage{}, err
	}
	page := ChangePage{Changes: make([]Change, 0, len(rows)), NextCursor: cursor, HasMore: more}
	var noteIDs, folderIDs []string
	for _, r := range rows {
		page.Changes = append(page.Changes, Change{Seq: r.Seq, Entity: r.Entity, Kind: r.Kind, NoteID: r.NoteID, FolderID: r.FolderID, Version: r.NoteVersion})
		page.NextCursor = r.Seq
		if r.Kind == changelog.KindUpsert || r.Kind == changelog.KindTombstone {
			switch r.Entity {
			case changelog.EntityNote:
				noteIDs = append(noteIDs, r.NoteID)
			case changelog.EntityFolder:
				folderIDs = append(folderIDs, r.FolderID)
			}
		}
	}
	liveNotes, err := s.notesWhere(ctx, tx, scope, noteIDs, `deleted_at IS NULL`)
	if err != nil {
		return ChangePage{}, err
	}
	binnedNotes, err := s.notesWhere(ctx, tx, scope, noteIDs, `deleted_at IS NOT NULL AND purged_at IS NULL`)
	if err != nil {
		return ChangePage{}, err
	}
	liveFolders, err := folders.LiveFolders(ctx, tx, scope, folderIDs)
	if err != nil {
		return ChangePage{}, err
	}
	binnedFolders, err := folders.BinnedFolders(ctx, tx, scope, folderIDs)
	if err != nil {
		return ChangePage{}, err
	}
	for i := range page.Changes {
		c := &page.Changes[i]
		noteNow, folderNow := liveNotes, liveFolders
		switch c.Kind {
		case changelog.KindUpsert:
		case changelog.KindTombstone:
			noteNow, folderNow = binnedNotes, binnedFolders
		default:
			continue
		}
		if n, ok := noteNow[c.NoteID]; ok && c.Entity == changelog.EntityNote {
			c.Note = &n
		}
		if f, ok := folderNow[c.FolderID]; ok && c.Entity == changelog.EntityFolder {
			c.Folder = &f
		}
	}
	return page, nil
}

// notesWhere returns those of ids that are the scope's notes in state (a constant of this file), by
// id.
func (s *Service) notesWhere(ctx context.Context, tx pgx.Tx, scope permission.Scope, ids []string, state string) (map[string]Note, error) {
	live := map[string]Note{}
	if len(ids) == 0 {
		return live, nil
	}
	rows, err := tx.Query(ctx,
		`SELECT `+noteColumns+` FROM notes n WHERE `+accessibleSQL+` AND `+state+` AND n.id = ANY($2::uuid[])`,
		scope.Actor(), ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		n, err := scanNote(rows)
		if err != nil {
			return nil, err
		}
		live[n.ID] = n.ViewFor(scope.Actor())
	}
	return live, rows.Err()
}
