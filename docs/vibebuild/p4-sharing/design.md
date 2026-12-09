# P4 design: per-note sharing and permissions

Status: decided autonomously (the user asked on 2026-11-20 to keep building and review later).
Inputs: ROADMAP P4; project-plan requirements v7 (BR2, BR3, BR5, BR6, BR16, BR17; R5.AC2-AC5, AC8,
AC9; US8-US11, US22); 04-design "Revoke and removal", "Delete", "Order of checks"; P3b (teams).

## Intent
An owner shares one note with chosen people from a team they both belong to. Recipients read and
edit it (text and title) like their own; only the owner shares, revokes, moves, tags, deletes,
restores or purges it. Access ends at once on the server when the owner revokes, the recipient
leaves the note, either of them leaves or is removed from the team the share came through, or the
team is deleted; the recipient's devices delete their copy at the next sync and tell the user.

Out of scope (P5): presence and the 2 s live gate. The live socket already relays edits; P4 only
makes it respect shares.

## Decisions
| # | Decision | Why |
|---|----------|-----|
| S1 | A share row is (note, recipient, team, shared_by, created_at). Revoking deletes the row; there is no "revoked" state in the table | The change feed carries the history; a re-share is a fresh row |
| S2 | A share is valid only while owner and recipient are both members of the share's team (BR16). The permission module checks it on every access (join on team_members), and every membership end deletes the affected rows in the same transaction | Defense in depth: a missed delete still grants nothing |
| S3 | Recipients may Read and Write (body, title). Delete, Restore, Purge, share, move (folder) and tags are owner-only (BR3): a recipient gets `403 not_owner` (they already know the note exists); a stranger still gets `404 forbidden_or_missing` | One rule in `permission.decide` |
| S4 | A recipient's patch may carry only `title` (and `base_version`); `folder_id` or `tags` is `403 not_owner` | Folders are per user; tags are the owner's organisation |
| S5 | Notes in answers carry `owner_id` and `access` (`owner` or `shared`). A recipient never sees the owner's `folder_id` or `deleted_with` (always null) | The folder is someone else's private structure |
| S6 | Every change to a note writes a feed row for the owner and for every current recipient (`changelog.AppendNote`). A share, a re-share and a restore write `upsert` for the recipient; ending access writes a new feed kind `revoked` for the recipient | 04-design: "a new share, a revoke and a re-share each add a fresh change-log row" |
| S7 | Soft delete keeps the shares (a restore shows the note again with them); recipients get a `tombstone` and drop the note from view. Purge deletes the shares | 04-design "Delete" |
| S8 | An edit by a recipient to a deleted note becomes the recipient's recovered copy and a notice for the owner (BR5), through a new permission action `Recover` (owner or recipient, deleted, not purged) | Reuses the P3a recovered-copy path |
| S9 | Live socket: following and pushing re-authorize as today (now share-aware); when a recipient loses access the hub drops that user's follow of the note (`NoteRevoked(note, user)`) | BR6 "the server rejects at once" |
| S10 | Removal preview: `GET /v1/teams/{id}/members/{user_id}/shares` lists the shares that would end (owner of the team or the member themself); titles only for notes the caller owns or receives | US10: "I first see the shares that will end", without leaking other people's titles |
| S11 | A device offline through a revoke is cleaned by the `revoked` row it reads at its next sync: feed rows are never compacted, so the row is always there. A list-based reconcile (`GET /v1/notes` vs local) is deferred until feed compaction exists | The feed is complete today; one mechanism fewer to get wrong |

## Data (migration 0014_shares.sql)
- `shares(note_id -> notes, recipient_id -> users, team_id -> teams ON DELETE CASCADE, shared_by -> users,
  created_at)`, primary key `(note_id, recipient_id)`, index on `recipient_id` and on `team_id`,
  (the owner never shares with themself: enforced in the service, `share_unavailable`).
- `change_log.kind` allows `revoked`.

## API
| Call | Who | Answer |
|------|-----|--------|
| `GET /notes/{id}/shares` | owner | the note's shares (recipient id, email, team id, team name, created_at) |
| `POST /notes/{id}/shares {user_id, team_id}` | owner | 201 share; 200 if that share already exists through that team; 409 `share_unavailable` (not both members of the team, or the recipient is the owner, or the note is deleted) |
| `DELETE /notes/{id}/shares/{user_id}` | owner (revoke), or the recipient themself (leave the note) | 204 |
| `GET /teams/{id}/members/{user_id}/shares` | team owner, or the member themself | the shares that end if this member goes |
| `GET /notes`, feed, note answers | everyone | also the notes shared with the caller, with `owner_id` and `access` |

## App
- Note screen: "Share" (owner): pick a team, then members; list of current shares with revoke.
  Recipients see "Shared by <email>" and "Leave this note"; folder and tag controls are hidden.
- Sync: `revoked` feed rows and the reconcile of S11 wipe the local copy and its queued edits and add a
  local notice ("<title> is no longer shared with you"). Shared notes show in "All notes" with a
  marker; they never go to the recipient's trash.
- Team member removal asks for confirmation with the count of shares that will end.

## Tests
- Permission decision table: owner / recipient / stranger x live / deleted / purged x every action.
- Integration: share and read/write as recipient; folder/tags/delete refused; revoke closes reads,
  pushes, patches and the socket follow; leave; removal from the team in both directions; re-share
  through another common team; team deletion; account removal; deleted note hides and restore shows;
  purge removes shares; recipient edit to a deleted note → recipient's copy + owner notice; feed rows
  for every audience; the removal preview hides titles of notes the caller is not a party to.
- App: feed `revoked` handling, reconcile, outbox rows of a revoked note discarded.
