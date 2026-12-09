# P9 progress ledger

Docker became available on 2026-11-24 (Docker Desktop 29.9.3). Everything below ran in throwaway
compose projects and containers with random passwords and keys, removed afterwards; nothing was
deployed or published.

## Verified with Docker
| Check | Result |
|-------|--------|
| API image build (Dockerfile with the audit and attachments directories) | built |
| Compose stack (project `note-verify`): health, bootstrap through `docker compose run`, sign-in, note | pass |
| Attachments volume: upload 201 from the non-root server (uid 65532), download bytes identical, one blob, volume owned by 65532 | pass |
| Audit file on its own volume (`/var/log/note/audit.log`) | written |
| `pnpm db:backup` in compose mode (pg_dump inside the db container) | pass |
| `pnpm db:restore-drill` against the compose database with the copied audit file: purge after the backup re-applied, migration 16, 4/4 checks, no password in the output | pass |
| `pnpm api:tls-check` (Caddy, local CA, redirect, no published port on the proxied server) | ALL TLS CHECKS PASSED |
| Race detector (`go test -race -tags integration ./...` in `golang:1.26-alpine` + `postgres:17-alpine`) | no data race; one test failure, see below |

## Fixed
- `TestSocketLimitsInTotalAndBeforeAuth` (P3a test) wrote an auth frame to the seventh socket, which
  the server closes at connect with 4006; on a slow run (race detector) the close came first and the
  test's write failed. The test now only waits for the close. Re-run: 5/5 under `-race`, the live
  package race-clean.

## Prepared (needs the user to act)
See plan.md: runbook (`docs/runbook.md`), Fly.io draft (`apps/api/deploy/fly/fly.toml`), EAS profiles
(`apps/mobile/eas.json`), usability check script.

## Open
- The Fly.io volume ownership for the non-root server (noted in fly.toml and the runbook "First deploy").
- Everything in plan.md "Needs the user".

## Docker Compose as the only Postgres (user, 2026-11-24)
The user removed the local PostgreSQL. `apps/api/docker-compose.yml` now has a `test` profile:
`testdb` (Postgres 17 in memory, 127.0.0.1:55432, trust auth because it is throwaway and local only)
and `gotest` (the pinned Go image with cgo for the race detector). `scripts/testdb.mjs` starts it when
no `TEST_DATABASE_ADMIN_URL` is set and removes it afterwards; Postgres tools run inside it when the PC
has none. `pnpm api:up` writes a git-ignored `apps/api/.env` with random local secrets the first time;
the secret scan now allows env files that git ignores and still flags any other.

Run through compose only (no local Postgres): `pnpm api:test-int` 20/20 packages; `pnpm sync:e2e`
20/20 (R2.AC1 2.8 s, R4.AC1 median 31 ms, max 33 ms); `pnpm api:test-race` 20/20 packages, 0 data races;
`pnpm api:up` healthy; `pnpm db:backup` + `pnpm db:restore-drill` pass (tools inside testdb);
`pnpm api:tls-check` all pass; JS 323 tests, typecheck, lint, secret scan clean. The test database is
removed after each run; the dev stack (`note-api-db-1`, `note-api-api-1`) is left running.
