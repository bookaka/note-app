# P3b progress ledger

Spec: docs/vibebuild/p3b-teams/design.md. Execution: inline, autonomous (user, 2026-11-20: "continue
the remaining tasks on your own, no review from me, best practice"). No git commits (working agreement).

## Environment rulings
- Docker Desktop did not start on this PC (its WSL backend hung, also after `wsl --shutdown`). The
  integration tests and the drill ran against a throwaway PostgreSQL 17 cluster made with the PC's
  own Postgres binaries (`initdb` in the session scratchpad, port 55432, trust auth on 127.0.0.1 only).
  The PC's existing PostgreSQL service was not touched. Cost if wrong: the compose stack (Dockerfile
  audit directory, compose audit volume, `pnpm db:backup` without `BACKUP_DATABASE_URL`) is
  unverified; see "Not verified".
- The PC has Node 20 (nvm) and the project needs 22+: a portable Node 22.23.5 (SHA-256 checked against
  nodejs.org) ran from the scratchpad; pnpm 12.16.1 through corepack. Nothing global was changed.
- Go 1.24.4 is installed; `GOTOOLCHAIN=auto` fetched go 1.26 for the module.

## Tasks
| # | Task | State |
|---|------|-------|
| 1 | Migration 0013 (server_settings, teams, team_members, invitations) + migsum | done |
| 2 | `permission.DecideTeam`, `AuthorizeTeam`, `MaintainTeam`, `TeamGranted` + decision tests | done |
| 3 | `internal/teams` service (create/list/get/rename/delete, roles, remove/leave, invitations, preview, accept, join) | done |
| 4 | Operator: account limit, remove-user (ownership hand-over), replay functions, revoke all sessions | done |
| 5 | HTTP handlers, permission classes, rate limits, error codes; OpenAPI contract; contract tests | done |
| 6 | Audit: new fields, `AUDIT_LOG_PATH` file; `api admin account-limit|remove-user|replay-audit|migrate` | done |
| 7 | Integration tests (teams, invitations, limits incl. concurrency, last owner incl. concurrency, deletion, removal, replay) | done |
| 8 | `pnpm db:backup`, `pnpm db:restore-drill`, helper lib + tests; compose audit volume; README runbook | done |
| 9 | Generated TS types; app: TeamsClient, Teams and Team screens, invitation sign-up, vi/en texts, error mapping, tests | done |

## Deviations from the design
- Lock order was fixed during the build: every path takes the team lock first, then the invitation,
  then `server_settings` (the first draft locked the invitation before the team, which could deadlock
  with a revoke). `lockInvitation` looks the team up without a lock, locks it, then locks and re-checks
  the invitation.
- Operator removal locks the user row `FOR NO KEY UPDATE` (not `FOR UPDATE`) so a concurrent join's
  membership insert (KEY SHARE on the user row) cannot deadlock with it.
- `replay-audit` reports "lost" items only when they are really missing from the restored data (the
  replay starts 5 minutes before the backup, so items created in that window are usually present).
  Found by the end-to-end drill.
- `replay-audit` clears the password of accounts whose password changed after the backup (instead of
  only listing them): the restored hash is the old password, which may be why it was changed.
- `api admin migrate` was added so the drill can bring an older backup to the current schema.

## Evidence
- Go: `gofmt -l` clean, `go vet ./...` and `go vet -tags integration ./...` clean; unit tests pass;
  integration tests (every package) pass against Postgres 17, including 8 new HTTP tests and 2 replay
  tests (contract-checked by `apitest`).
- JS: `pnpm test` 289 passed (44 files, 17 new tests); `pnpm typecheck`, `pnpm lint`, `pnpm secret-scan` clean;
  the generated-types drift check passes.
- End-to-end drill (real server binary, real HTTP): bootstrap, create team, invite, accept (new
  account), note; `db:backup`; then revoke an invitation, delete a note for good, promote, leave,
  change a password; `db:restore-drill` restored, migrated to 13, re-applied revoke / purge / role
  change / leave, ended every session, cleared the changed password, and passed all four checks.

## Not verified
- (Verified on 2026-11-24 with Docker, see p9-release/progress.md: the image build, the compose audit
  volume, `pnpm db:backup` in compose mode, the restore drill against compose, the race detector.)
- The app screens on an emulator or phone (Teams list, Team detail, "I have an invitation").
- Production hosting, encryption at rest and off-site backup storage: not chosen (needs the user,
  design D18).

## Minor (deferred)
- `GET /v1/teams/{id}` takes the team's write lock (simple and correct; fine for ~10 users).
- A removed (disabled) account's email cannot be invited again (`account_exists`); the operator can
  re-enable it with SQL. A re-enable command can come later.
- Membership changes do not go through the change feed; the app reloads team screens on focus (P4 adds
  share rows to the feed, where offline devices need them).
- The in-memory rate limiters reset on restart (one instance; same as the existing sign-in limiter).
