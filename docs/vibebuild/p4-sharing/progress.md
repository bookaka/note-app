# P4 progress ledger

Spec: docs/vibebuild/p4-sharing/design.md. Execution: inline, autonomous (user, 2026-11-20: "keep
going with the other features, I will review later"). No git commits (working agreement).
Environment as in P3b (throwaway Postgres 17 from the PC's binaries on port 55432; portable Node 22;
Docker still down).

## Tasks
| # | Task | State |
|---|------|-------|
| 1 | Migration 0014 (shares; change_log kind `revoked`) | done |
| 2 | Permission: share-aware `decide` (recipient may Read, Write, Recover; owner-only actions are `ErrNotOwner`), valid-share check joined on team memberships, `Share` and `Recover` actions, `Granted.Owner()/Shared()` | done |
| 3 | Change log: `AppendNote` (owner + recipients), `NoteAudience`; every note write uses it; purge tells every viewer and deletes the shares | done |
| 4 | Notes: `owner_id` / `access`, recipient view masks folder and trash branch, list and feed include valid shares, recipient patch limited to title | done |
| 5 | Recovered copies for recipients (`Recover`), notice to the owner | done |
| 6 | `internal/shares`: list, add, revoke/leave, end through a team (both directions), removal preview | done |
| 7 | Teams: removal, leave, team deletion, operator removal and replay end shares in the same transaction | done |
| 8 | Live hub: `NoteRevoked(note, user)` denies only that user's follow | done |
| 9 | HTTP routes, `share_unavailable`, `not_owner` on note paths; OpenAPI; contract tests | done |
| 10 | Integration tests (6 HTTP, 1 live) | done |
| 11 | App: local schema v3 (`shared`), feed `revoked`, shared tombstones leave the device, share screen, leave note, removal previews in the team screen, vi/en texts, tests | done |

## Deviations from the design
- S11: the list-based reconcile is deferred (the feed is never compacted, so the `revoked` row always
  reaches an offline device). Recorded in design.md.
- Leaving a note uses the recipient's Read grant (a recipient may leave whatever they may read).
- Sharing an existing share again through another team answers the existing share (its team is not
  changed); revoke and share again to move it.

## Evidence
- Go: gofmt and vet (with and without the integration tag) clean; every package's unit and
  integration tests pass, including the new share tests: recipient read/write, owner-only refusals,
  revoke and leave, both-direction end on removal, re-share through another team, team deletion,
  account removal, a stale share grants nothing, delete/restore/purge, recipient recovered copy, and
  the live socket denying only the revoked user.
- JS: `pnpm test` 293 passed; typecheck, lint clean; the generated-types drift check passes.

## Not verified
- App screens (share, leave, previews) on an emulator or phone.
- Docker (unchanged from P3b).

## Minor (deferred)
- Recipients see the owner as an id only (`owner_id`); showing the owner's email on a shared note needs
  a lookup through a common team (P5 presence will need the same).
- `GET /v1/notes/{id}/shares` and share changes take the note's write lock (simple; ~10 users).
