# Verification: p3a-api
Date: 2026-11-14. Outcome: **PASSED WITH ACCEPTED RISKS**. Every acceptance criterion passes on this PC except what cannot be proven without a repository (CI) or a host (encryption at rest); both were known limits of the phase. The user chose not to run an independent review for T22 to T32 (see "Accepted risks").

## Fresh run (this session, after the last code change)
- `gofmt -l .`: empty. `go vet ./...` and `go vet -tags integration ./...`: clean. `go mod tidy -diff`: empty.
- `go test ./...` and `go test -tags integration ./...` against a throwaway Postgres 17: all 18 packages pass. `internal/e2e`, `internal/httpapi` and `internal/live` passed three runs in a row run side by side (load on the PC).
- `go test -race -tags integration ./...`: all packages pass in a `golang:1.26-alpine` container (no cgo on this PC); `internal/httpapi` re-run after the RI24 change: pass.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (87 tests, incl. the generated-types drift check), `pnpm secret-scan`: clean.
- `docker compose up` as a fresh project (new volume, throwaway password, other host ports): 9 migrations applied, `/health` 200 ready, 503 with the database stopped, 200 after it restarted; the api container runs as `nonroot`, read-only root filesystem, `cap_drop: ALL`. Removed afterwards.
- `pnpm api:tls-check`: 4 of 4 checks pass (output in `build-log.md`, T31).

## Acceptance criteria
| AC | Result | Evidence |
|----|--------|----------|
| AR1.AC1 contract is the source of truth; every route in the document | PASS | `core_test.go` route/contract test; `pendingOperations` is empty; the socket route must be in `live-protocol.md` |
| AR1.AC2 generated TS types; contract test fails on a wrong shape | PASS | `pnpm gen:api` + regeneration drift test (`scripts/api-types.test.ts`); `internal/apitest` validates every response (7 wrong-shape cases) |
| AR1.AC3 bearer header only; socket token in the first frame | PASS | T11 (query/cookie tokens refused); T23 (token in the URL ignored, 4001) |
| AR1.AC4 CORS allow-list, empty by default | PASS | T11 preflight tests; socket `Origin` uses the same list (T23) |
| AR1.AC5 one error shape, one pagination style | PASS | T10/T11 tests; panics never leak; T32 redaction test |
| AR2.AC1 `docker compose up` from a fresh checkout, health tied to the database | PASS | fresh run above (2026-11-14), first shown in T5 |
| AR2.AC2 documented commands; CI config runs them | PASS / CI UNPROVEN | `apps/api/README.md`, root `pnpm api:*` scripts; `.github/workflows/ci.yml` and its tests; never run in CI (no repository) |
| AR2.AC3 names only in `.env.example`; no secret committed | PASS | secret scan clean; throwaway passwords live only in the shell (no repository to commit to) |
| AR2.AC4 P1 dev server removed; P1 code still builds | PASS | T2 (folder gone, no reference); `pnpm typecheck` and the mobile tests pass |
| AR2.AC5 migrations versioned; an edited applied file is detected | PASS | T4 manifest test and startup check; 9 migrations recorded |
| AR3.AC1 no sign-up; bootstrap once | PASS | T15 (8 parallel bootstraps make one account; Docker run in `build-log.md`) |
| AR3.AC2 sign-in, one generic error, rate limit | PASS | T14 |
| AR3.AC3 hashes; logout / logout-all end tokens on API and socket at once | PASS | T13, T14; T23 (logout closes that session's socket, logout-all and a CLI reset close all of them) |
| AR3.AC4 every non-public route rejects an unauthenticated call | PASS | route-walking test (T14), socket auth tests (T23) |
| AR3.AC5 email or username sign-in, same error | PASS | T14 |
| AR3.AC6 Google link-only with PKCE, unknown identity refused | PASS (fake provider) | T16 against `fakeidp`; real Google untested (RI10, accepted) |
| AR3.AC7 link and unlink; last method kept; secret from env | PASS | T16; linking now also needs the account password (RI24, changed at verify) |
| AR4.AC1 one permission module on every path | PASS | `Granted`/`Scope` with unexported fields; AST test (`permission/services_test.go`) over every exported service function; review of handlers and socket |
| AR4.AC2 deny by default, indistinguishable from missing | PASS | per-path tests: notes, feed, body, lifecycle, notices, socket `denied` byte-identical |
| AR4.AC3 a path without a permission fails a test | PASS | route helper and route test (T11); the AST test fails for a new ungranted service function (shown by a mutation) |
| AR5.AC1 client ids, versions, idempotency | PASS | T19, T27 (replays, mismatch 422, concurrent keys) |
| AR5.AC2 one global change log in commit order, no skipped row | PASS | T18 concurrency test; T30 kill consistency |
| AR5.AC3 last write wins, stale writer told | PASS | T19 (`superseded`) |
| AR5.AC4 five devices end the same, nothing lost | PASS | T21 |
| AR5.AC5 commit-to-visible under 5 s, recorded | PASS | `measurements.md`: worst 3.1 s at a 3 s poll |
| AR5.AC6 delete shows as a tombstone | PASS | T27 |
| AR6.AC1 append-only log, bytes unchanged, malformed refused before storing | PASS | T22, T23 (relay with the stored bytes, after commit) |
| AR6.AC2 reconnect with state; offline edits converge | PASS | T23 diff for a state vector; T25 100 seeded lossy runs, JS read-back |
| AR6.AC3 first-frame auth, permission per frame, session end closes, lost note unfollowed | PASS | T23 |
| AR6.AC4 size and rate limits; a bad message closes only that socket | PASS | T22, T24 (the P1 crash regression test) |
| AR6.AC5 Go-only compaction decided by a measured spike; nothing lost | PASS | `spike-s1.md`; T26 (JS read-back of compacted snapshots, races) |
| AR6.AC6 reconnect storm loses and duplicates nothing | PASS | T25, 10 runs |
| AR7.AC1 soft delete 30 days, owner-only restore, text intact | PASS | T27 |
| AR7.AC2 purge after 30 days, restore refused with an explanation | PASS | T27 (job with an injected clock; 410 `note_purged`) |
| AR7.AC3 delete now | PASS | T27 |
| AR7.AC4 edit to a deleted note: recovered copy and notice; order permission, deleted, purged | PASS | T28 (REST, patch and socket) |
| AR7.AC5 an id owned by someone else: conflict, nothing revealed | PASS | T19; purged ids too (T27) |
| AR8.AC1 notices stored, fetched, marked read | PASS | T29 |
| AR8.AC2 minimum version: typed upgrade-required, health reachable | PASS | T11 (426); T23 (4426 on the socket) |
| AR9.AC1 no content, tokens or passwords in logs | PASS | T3 logger tests; T32 full-session redaction test |
| AR9.AC2 secrets only from env; clear failure when missing | PASS | T3 config tests |
| AR9.AC3 clean shutdown; a kill mid-write leaves the database consistent | PASS | T30 (fault injection at every statement of 9 writes, graceful shutdown, process kill) |
| AR9.AC4 TLS evidence; at-rest encryption recorded as pending | PASS / AT REST PENDING | T31 `api:tls-check`; encryption at rest waits for the P3b host (PR12) |

## Decisions made by the user at verify (2026-11-14)
1. Behaviour kept as built: one recovered copy per deleted note and editor (T28); a notice also when the owner edits their own deleted note (T28); 3 sockets waiting for auth per address, clients retry on 4006 (T24/T25, T25-I1 closed); a body append bumps the note's version (T22).
2. RI24 fixed: starting a Google link (`POST /v1/auth/google/link/start`) now needs the account's `password`; a wrong one is 400 `validation_failed` (never 401) and counts in the sign-in throttle (5 per account and address, then 429). Contract and TypeScript types updated; test `TestLinkingGoogleNeedsTheAccountPassword`; a mutation that skips the check fails it.
3. RI23 (first Google sign-in links by verified email) kept as designed; RI25 accepted, with the app-side confirmation step and an https app link left to P3a-app.
4. RI10, RI16, RI18, RI19 accepted.
5. No independent review of T22 to T32.

## Also found and fixed during verify
- The full-session log test (`redaction_test.go`) could fail under load: the test closed the socket itself right after logout, so sometimes the client's close (1000) arrived before the revocation's 4002. The test now waits for the server's 4002 and for the log lines; 15 runs alone and 3 runs under load passed.
- `docker-compose.yml`: the API host port is now `${API_PORT:-8080}` (default unchanged) so a fresh project can be checked next to the running dev stack.

## Accepted risks (carried forward)
1. T22 to T32 had no independent review (the risky track asks for one); each task had an in-session review and hand-made mutation checks. Tasks before T22 had reviewer rounds.
2. CI has never run (no repository). Google sign-in is tested only against a fake provider. Encryption at rest is pending the P3b host.
3. Purged content can remain in dead tuples, WAL and backups (RI19). A wrong database clock could purge early (RI18). Address rotation weakens the sign-in throttle (RI16).
4. All writes serialize on the change-log counter (RI4): fine for about ten users; recheck when live editing arrives (P5).
5. The Yjs port is unaudited (RI13); updates are size-capped before decoding.
6. Open for later phases: RI20 (recovered copies under another account once sharing exists, P4), RI21 (the P1 app still speaks the old protocol, P3a-app).

## Notes for the next phases
- The dev stack that was already running (`note-api`, started 2026-11-04) runs an old image. `pnpm api:up` rebuilds it; migrations 0008 and 0009 then apply to its volume.
- P3a-app must: use `note.version` from embedded notes, treat body changes in the feed as "fetch the doc", retry with the same `Idempotency-Key`, retry sockets refused with 4006 after a random wait, send the password when linking Google, and add the confirmation step before `link/complete`.
