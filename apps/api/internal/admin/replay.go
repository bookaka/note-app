package admin

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"time"

	"note/api/internal/folders"
	"note/api/internal/lifecycle"
)

// ReplayReport is what replay-audit did.
type ReplayReport struct {
	Read, Skipped, Considered int
	Applied                   map[string]int // event name -> events that changed data
	Unchanged                 map[string]int // event name -> events already reflected in the data
	Lost                      []string       // data created after the backup that cannot come back
	ResetPassword             []string       // accounts whose password changed after the backup (now cleared)
	SessionsEnded             int64          // accounts whose sessions were ended at the end
}

type auditLine struct {
	Time         string `json:"time"`
	Event        string `json:"event"`
	Name         string `json:"audit_event"`
	UserID       string `json:"user_id"`
	TargetUserID string `json:"target_user_id"`
	TeamID       string `json:"team_id"`
	InvitationID string `json:"invitation_id"`
	Role         string `json:"role"`
	Limit        string `json:"limit"`
	NoteID       string `json:"note_id"`
	NoteIDs      string `json:"note_ids"`
	FolderID     string `json:"folder_id"`
	FolderIDs    string `json:"folder_ids"`
}

// maxAuditLine is the longest line read; longer lines (not ours) are skipped.
const maxAuditLine = 1 << 20

// ReplayAudit re-applies, to a restored database, the audited events at or after since (the time
// the backup was taken), read as JSON lines from in. Lines that are not audit lines (the server's
// other logs) are skipped. Every replay step is idempotent, so overlapping the backup time is safe.
// At the end every session is ended: the restored sessions table predates revocations.
func ReplayAudit(ctx context.Context, e *Env, in io.Reader, since time.Time) (ReplayReport, error) {
	if e.Teams == nil || e.Authz == nil {
		return ReplayReport{}, errors.New("admin: replay needs the teams service")
	}
	rep := ReplayReport{Applied: map[string]int{}, Unchanged: map[string]int{}}
	reset := map[string]bool{}
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 64<<10), maxAuditLine)
	for sc.Scan() {
		rep.Read++
		var l auditLine
		line := sc.Bytes()
		if i := strings.IndexByte(string(line), '{'); i > 0 {
			line = line[i:] // a log collector's prefix ("api-1  | {...}")
		}
		if json.Unmarshal(line, &l) != nil || l.Event != "audit" || l.Name == "" {
			rep.Skipped++
			continue
		}
		at, err := time.Parse(time.RFC3339, l.Time)
		if err != nil {
			rep.Skipped++
			continue
		}
		if at.Before(since) {
			continue
		}
		rep.Considered++
		applied, known, err := replayOne(ctx, e, l, &rep, reset)
		if err != nil {
			return rep, fmt.Errorf("admin: replay of %s at %s failed: %w", l.Name, l.Time, err)
		}
		if !known {
			continue
		}
		if applied {
			rep.Applied[l.Name]++
		} else {
			rep.Unchanged[l.Name]++
		}
	}
	if err := sc.Err(); err != nil {
		return rep, fmt.Errorf("admin: reading the audit log failed: %w", err)
	}
	for u := range reset {
		rep.ResetPassword = append(rep.ResetPassword, u)
	}
	sort.Strings(rep.ResetPassword)
	// The restored hash is the password from before the change, which may be the reason it was
	// changed. Clear it: the account cannot sign in with a password until the operator resets it.
	for _, u := range rep.ResetPassword {
		if _, err := e.Pool.Exec(ctx, `UPDATE users SET password_hash = NULL WHERE id = $1::uuid`, u); err != nil {
			return rep, fmt.Errorf("admin: clearing an old password failed: %w", err)
		}
	}
	n, err := e.Teams.RevokeAllSessions(ctx)
	if err != nil {
		return rep, fmt.Errorf("admin: ending the sessions failed: %w", err)
	}
	rep.SessionsEnded = n
	return rep, nil
}

func splitIDs(list string) []string {
	var out []string
	for _, id := range strings.Split(list, ",") {
		if id = strings.TrimSpace(id); id != "" {
			out = append(out, id)
		}
	}
	return out
}

// replayOne applies one event. known is false for events that need no replay.
func replayOne(ctx context.Context, e *Env, l auditLine, rep *ReplayReport, reset map[string]bool) (applied, known bool, err error) {
	t := e.Teams
	switch l.Name {
	case "team_deleted":
		applied, err = t.ReplayTeamDeleted(ctx, l.TeamID)
	case "member_removed", "member_left":
		applied, err = t.ReplayMemberGone(ctx, l.TeamID, l.TargetUserID)
	case "role_changed":
		applied, err = t.ReplayRoleChanged(ctx, l.TeamID, l.TargetUserID, l.Role)
	case "member_joined":
		applied, err = t.ReplayMemberJoined(ctx, l.TeamID, l.UserID)
		if err == nil && !applied && !exists(ctx, e, `SELECT EXISTS (SELECT 1 FROM team_members WHERE team_id::text = $1 AND user_id::text = $2)`, l.TeamID, l.UserID) {
			rep.Lost = append(rep.Lost, "membership of "+l.UserID+" in team "+l.TeamID)
		}
	case "invitation_used":
		applied, err = t.ReplayInvitationUsed(ctx, l.InvitationID, l.UserID)
	case "invitation_revoked":
		applied, err = t.ReplayInvitationRevoked(ctx, l.InvitationID)
	case "account_removed":
		applied, err = t.ReplayAccountRemoved(ctx, l.TargetUserID)
	case "account_limit_set":
		limit, convErr := strconv.Atoi(l.Limit)
		if convErr != nil {
			return false, false, nil
		}
		err = t.SetAccountLimit(ctx, limit)
		applied = err == nil
	case "note_deleted_now":
		applied, err = lifecycle.PurgeForReplay(ctx, e.Pool, e.Authz, l.NoteID)
	case "notes_purged":
		for _, id := range splitIDs(l.NoteIDs) {
			ok, perr := lifecycle.PurgeForReplay(ctx, e.Pool, e.Authz, id)
			if perr != nil {
				return false, true, perr
			}
			applied = applied || ok
		}
	case "folder_deleted_now":
		applied, err = folders.PurgeForReplay(ctx, e.Pool, e.Authz, l.FolderID)
	case "folders_purged":
		for _, id := range splitIDs(l.FolderIDs) {
			ok, perr := folders.PurgeForReplay(ctx, e.Pool, e.Authz, id)
			if perr != nil {
				return false, true, perr
			}
			applied = applied || ok
		}
	case "team_created":
		// The replay starts a few minutes before the backup, so the team may well be in it.
		if !exists(ctx, e, `SELECT EXISTS (SELECT 1 FROM teams WHERE id::text = $1)`, l.TeamID) {
			rep.Lost = append(rep.Lost, "team "+l.TeamID+" (created after the backup)")
		}
		return false, false, nil
	case "account_created":
		if !exists(ctx, e, `SELECT EXISTS (SELECT 1 FROM users WHERE id::text = $1)`, l.UserID) {
			rep.Lost = append(rep.Lost, "account "+l.UserID+" (created after the backup; invite them again)")
		}
		return false, false, nil
	case "password_changed", "password_reset":
		reset[l.UserID] = true
		return false, false, nil
	default:
		return false, false, nil
	}
	return applied, true, err
}

// exists runs an EXISTS query; a failed query counts as "not there" (the item is then reported as
// lost, which only asks the operator to look).
func exists(ctx context.Context, e *Env, sql string, args ...any) bool {
	var ok bool
	if err := e.Pool.QueryRow(ctx, sql, args...).Scan(&ok); err != nil {
		return false
	}
	return ok
}

// PrintReplayReport writes the report for the operator.
func PrintReplayReport(w io.Writer, rep ReplayReport) {
	fmt.Fprintf(w, "audit lines read: %d (not audit lines: %d), events since the backup: %d\n", rep.Read, rep.Skipped, rep.Considered)
	names := map[string]bool{}
	for k := range rep.Applied {
		names[k] = true
	}
	for k := range rep.Unchanged {
		names[k] = true
	}
	var sorted []string
	for k := range names {
		sorted = append(sorted, k)
	}
	sort.Strings(sorted)
	for _, k := range sorted {
		fmt.Fprintf(w, "  %-20s applied %d, already in the data %d\n", k, rep.Applied[k], rep.Unchanged[k])
	}
	fmt.Fprintf(w, "sessions ended: every session of %d account(s); everyone signs in again\n", rep.SessionsEnded)
	if len(rep.ResetPassword) > 0 {
		fmt.Fprintln(w, "passwords changed after the backup were cleared (run reset-password for each before they can sign in):")
		for _, u := range rep.ResetPassword {
			fmt.Fprintln(w, "  user", u)
		}
	}
	if len(rep.Lost) > 0 {
		fmt.Fprintln(w, "made after the backup and not recoverable from the audit log:")
		for _, l := range rep.Lost {
			fmt.Fprintln(w, "  ", l)
		}
	}
}
