package lifecycle

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"note/api/internal/bodysync"
	"note/api/internal/changelog"
	"note/api/internal/db"
	"note/api/internal/folders"
	"note/api/internal/notes"
	"note/api/internal/permission"
)

// ErrNotDeleted means the note was restored before the recovered copy could be made: the caller
// should simply apply the edit to it.
var ErrNotDeleted = errors.New("lifecycle: the note is not deleted")

// NoticeEditAfterDelete is the notice kind for an edit that reached a deleted note.
const NoticeEditAfterDelete = "edit_to_deleted_note"

const recoveredPrefix = "Recovered: "

// Edit is what a device tried to apply to a deleted note: a Yjs update or a metadata patch.
type Edit struct {
	Update []byte
	Ref    string
	Patch  *notes.PatchInput
}

// RecoverEdit handles an edit to a deleted note. Nothing is applied to the deleted note. The
// editor gets one recovered copy per deleted note: the first edit creates it (title
// "Recovered: <title>", its folder (if that folder is still live) and tags, and the deleted note's
// snapshot and updates copied byte for byte), later edits, retries and other devices of the editor
// add to the same copy. Creating the copy also stores a notice for the owner and change rows for
// both. It returns the copy's id.
//
// Locks: folders before notes (the permission package rule): the folder the copy goes into first,
// then the deleted note, then the copy. Every other path locks one note only, and two recoveries of
// one note serialize on the deleted note's lock, so the order cannot deadlock.
func (s *Service) RecoverEdit(ctx context.Context, scope permission.Scope, noteID string, edit Edit) (string, error) {
	if !scope.Valid() {
		return "", permission.ErrForbiddenOrMissing
	}
	if s.body == nil {
		return "", errors.New("lifecycle: no body service")
	}
	if edit.Update != nil {
		if err := s.body.Check(edit.Update); err != nil {
			return "", err
		}
	}
	var copyID string
	var appended *bodysync.Appended
	err := db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		folderID, err := s.copyFolder(ctx, tx, scope, noteID, edit.Patch)
		if err != nil {
			return err
		}
		// Recover: the owner or a recipient of a valid share (S8); a stranger is not found, a
		// purged note is 410, a note restored meanwhile is ErrNotDeleted.
		orig, err := s.authz.Authorize(ctx, tx, scope.Actor(), noteID, permission.Recover)
		if errors.Is(err, permission.ErrNotDeletedForRecover) {
			return ErrNotDeleted
		}
		if err != nil {
			return err
		}
		if !orig.Is(permission.Recover) || !orig.HeldBy(tx) {
			return permission.ErrForbiddenOrMissing
		}
		if !orig.Deleted() {
			return ErrNotDeleted
		}
		// The editor's live copy of this note, if one was made before.
		err = tx.QueryRow(ctx,
			`SELECT id::text FROM notes WHERE recovered_from = $1::uuid AND owner_id = $2::uuid AND deleted_at IS NULL
			 ORDER BY created_at DESC, id LIMIT 1`, orig.NoteID(), scope.Actor()).Scan(&copyID)
		if errors.Is(err, pgx.ErrNoRows) {
			copyID, err = s.makeCopy(ctx, tx, orig, scope.Actor(), folderID)
		}
		if err != nil {
			return err
		}
		cp, err := s.authz.Authorize(ctx, tx, scope.Actor(), copyID, permission.Write)
		if err != nil {
			return err
		}
		if edit.Update != nil {
			a, err := s.body.AppendInTx(ctx, tx, cp, edit.Update, edit.Ref)
			if err != nil {
				return err
			}
			appended = &a
		}
		if edit.Patch != nil {
			return patchCopy(ctx, tx, cp, *edit.Patch, folderID)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	if appended != nil {
		s.body.Committed(*appended)
	}
	return copyID, nil
}

var uuidShape = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// copyFolder authorizes, before any note is locked, the folder the recovered copy goes into: the
// folder the patch names (refused with folders.ErrUnavailable if it is not the caller's live
// folder), none when the patch moves the note to the top level, otherwise the deleted note's own
// folder if it is still live (else the top level). The share lock it takes keeps that folder from
// being binned until the copy is committed. It returns the folder id or nil.
func (s *Service) copyFolder(ctx context.Context, tx pgx.Tx, scope permission.Scope, noteID string, p *notes.PatchInput) (*string, error) {
	if p != nil && p.FolderID != nil {
		g, err := folders.AuthorizeTarget(ctx, tx, s.authz, scope, *p.FolderID)
		if err != nil {
			return nil, err
		}
		id := g.FolderID()
		return &id, nil
	}
	if p != nil && p.ClearFolder {
		return nil, nil
	}
	id := strings.ToLower(noteID)
	if !uuidShape.MatchString(id) {
		return nil, nil // Authorize refuses it next
	}
	// A plain read limited to the caller's own notes (as a list is); the note is authorized next.
	var folderID *string
	err := tx.QueryRow(ctx, `SELECT folder_id::text FROM notes WHERE id = $1::uuid AND owner_id = $2::uuid`, id, scope.Actor()).Scan(&folderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil || folderID == nil {
		return nil, err
	}
	g, err := folders.AuthorizeTarget(ctx, tx, s.authz, scope, *folderID)
	if errors.Is(err, folders.ErrUnavailable) {
		return nil, nil // binned or gone since: the copy goes to the top level
	}
	if err != nil {
		return nil, err
	}
	fid := g.FolderID()
	return &fid, nil
}

// makeCopy creates the recovered copy and its notice under the deleted note's grant, in folderID
// (authorized by copyFolder) or at the top level.
func (s *Service) makeCopy(ctx context.Context, tx pgx.Tx, orig permission.Granted, editor string, folderID *string) (string, error) {
	var title string
	var tags []string
	if err := tx.QueryRow(ctx, `SELECT title, tags FROM notes WHERE id = $1::uuid`, orig.NoteID()).Scan(&title, &tags); err != nil {
		return "", err
	}
	id, err := newUUID()
	if err != nil {
		return "", err
	}
	if tags == nil {
		tags = []string{}
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO notes (id, owner_id, title, folder_id, tags, recovered_from, recovered_key)
		 VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::uuid, $7)`,
		id, editor, recoveredTitle(title), folderID, tags, orig.NoteID(), "copy-"+id); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO yjs_snapshots (note_id, data, upto_update_id, bytes)
		 SELECT $1::uuid, data, 0, bytes FROM yjs_snapshots WHERE note_id = $2::uuid`, id, orig.NoteID()); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO yjs_updates (note_id, data, client_ref)
		 SELECT $1::uuid, data, client_ref FROM yjs_updates WHERE note_id = $2::uuid ORDER BY id`, id, orig.NoteID()); err != nil {
		return "", err
	}
	// The copy's text refers to the same att: ids: it gets rows of its own for the same blobs (P6, A3).
	if _, err := tx.Exec(ctx,
		`INSERT INTO attachments (note_id, id, uploaded_by, kind, mime, name, size, sha256, created_at)
		 SELECT $1::uuid, id, uploaded_by, kind, mime, name, size, sha256, created_at FROM attachments WHERE note_id = $2::uuid`,
		id, orig.NoteID()); err != nil {
		return "", err
	}
	if _, err := changelog.Append(ctx, tx, editor, id, changelog.KindUpsert, 1); err != nil {
		return "", err
	}
	payload, _ := json.Marshal(map[string]string{"recovered_note_id": id, "editor_id": editor})
	if _, err := tx.Exec(ctx,
		`INSERT INTO notices (user_id, kind, note_id, payload) VALUES ($1::uuid, $2, $3::uuid, $4)`,
		orig.Owner(), NoticeEditAfterDelete, orig.NoteID(), payload); err != nil {
		return "", err
	}
	if _, err := changelog.Append(ctx, tx, orig.Owner(), orig.NoteID(), changelog.KindNotice, orig.Version()); err != nil {
		return "", err
	}
	return id, nil
}

// patchCopy applies a metadata patch to the copy (a new title keeps the "Recovered: " prefix). A
// folder change uses folderID, which copyFolder authorized.
func patchCopy(ctx context.Context, tx pgx.Tx, cp permission.Granted, p notes.PatchInput, folderID *string) error {
	if !cp.Is(permission.Write) || !cp.HeldBy(tx) {
		return permission.ErrForbiddenOrMissing
	}
	var title *string
	if p.Title != nil {
		t := recoveredTitle(*p.Title)
		title = &t
	}
	var version int64
	if err := tx.QueryRow(ctx,
		`UPDATE notes SET title = COALESCE($2, title),
		   folder_id = CASE WHEN $3 THEN NULL WHEN $4 THEN $5::uuid ELSE folder_id END,
		   tags = COALESCE($6, tags), version = version + 1, updated_at = now()
		 WHERE id = $1::uuid RETURNING version`, cp.NoteID(), title, p.ClearFolder, p.FolderID != nil, folderID, p.Tags).Scan(&version); err != nil {
		return err
	}
	_, err := changelog.Append(ctx, tx, cp.Actor(), cp.NoteID(), changelog.KindUpsert, version)
	return err
}

func recoveredTitle(title string) string {
	t := recoveredPrefix + title
	for utf8.RuneCountInString(t) > notes.MaxTitleChars {
		_, size := utf8.DecodeLastRuneInString(t)
		t = t[:len(t)-size]
	}
	return t
}

func newUUID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

// RecoverUpdate is RecoverEdit for one Yjs update from the live socket (live.Recoverer). If the note
// was restored at that very moment it returns no id and no error: the socket answers "rejected"
// without a copy, and the client opens the note again and resends its update.
func (s *Service) RecoverUpdate(ctx context.Context, scope permission.Scope, noteID string, update []byte, ref string) (string, error) {
	id, err := s.RecoverEdit(ctx, scope, noteID, Edit{Update: update, Ref: ref})
	if errors.Is(err, ErrNotDeleted) {
		return "", nil
	}
	return id, err
}
