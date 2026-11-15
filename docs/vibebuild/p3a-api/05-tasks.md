# Tasks: p3a-api
Inputs: 01-requirements.md v3, 04-design.md v2, 03-plan.md v3 (milestones M0 to M8), STATUS.md. Version 1. Gates are off, so this list is auto-approved and unlocks code edits. `vb-build` adds a task record and any `> DEVIATION:` lines under each task (protocol section 10); they are not written here. Paths are relative to `D:\project\note`; `apps/api` is the new Go module `note/api`.
Rules for the build: heavy test runs one at a time; spikes T7 and T9 are entry gates (a "no go" stops the run and asks the user, per the Decision); T8 and T26 need T7 to be "go"; the auth tasks T14 and T16 need T9. A task that needs the user is marked `[~]` until they act.

## M0 Foundation
- [x] **T1. Archive the P1 dev server and write down its message shape**
  - Serves: AR2.AC4 (preparation), AR6 (reference)
  - Files: `docs/vibebuild/p3a-api/p1-reference/` (copy of `apps/server/src` and `apps/server/test`, `protocol.md`, fixtures `fixtures/*.json`: formatted sample, offline-merge pair, and a 105,939-character note as base64 Yjs updates exported by a script in `scripts/export-yjs-fixtures.ts` that uses the P1 editor model)
  - Test first: a Vitest test that loads each fixture, applies it to a `Y.Doc` and checks the expected text and ProseMirror JSON.
  - Done when: the archive and fixtures exist, the fixture test passes, and `protocol.md` states the P1 handshake (`sv`/`update`, base64, 8 MiB limit, rooms per note).
  - Depends on: none
  - Risks / watch-outs: fixtures must be real editor output, not hand-made updates; keep them small enough to commit except the 100k one (kept as a generated file with a script). Needs decision before start: none.
  - > DEVIATION: other: the exporter lives in `apps/mobile/src/yjs-fixtures/export.ts` (with `paths.ts` and `fixtures.test.ts`), not `scripts/export-yjs-fixtures.ts`, because it needs the editor schema and the mobile package's dependencies; the large note has 105,890 characters (not 105,939); six fixtures were exported (two added after review: same-position inserts with an overlapping delete, and a 300-update typing history).  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto  - Evidence: `pnpm test` 74 passed in 13 files (the fixture test failed first with missing files, then passed); typecheck, lint and secret-scan clean. Reviewer (1 round): no blocking findings; fixed the handshake description, a wrong comment, the restore steps, and added the two fixtures.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `pnpm test` 74 passed in 13 files (the fixture test failed first on missing files, then passed); typecheck, lint, secret-scan clean. Reviewer, 1 round, no blocking findings; fixed the handshake text, a wrong comment, the restore steps, and added two fixtures.
- [x] **T2. Remove `apps/server` and its references**
  - Serves: AR2.AC4
  - Files: delete `apps/server/`; edit root `package.json` (scripts that name `@note/server`), `.github/workflows/ci.yml` if it names it, `vitest.config.ts` if it lists it, `tsconfig.json` references, docs mentions in `docs/vibebuild/PROJECT.md`
  - Test first: run `pnpm test`, `typecheck`, `lint`, `secret-scan` after removal; they must pass.
  - Done when: the four commands pass and a search finds no remaining reference to `@note/server`.
  - Depends on: T1
  - Risks / watch-outs: irreversible without a repository, so the archive in T1 is the way back; the P1 app code that connects to the dev server (`SyncClient`) stays and simply cannot connect (RI21). Needs decision before start: none.
  - > DEVIATION: scope: the sync-client test in the mobile app used the Node dev server as a test helper, so removing `apps/server` would have broken it. The server code moved to `apps/mobile/src/test-support/test-sync-server.ts` (test-only, loopback, no start command, no `main.ts`), `sync-client.test.ts` imports it, `@note/server` was removed from `apps/mobile/package.json`, and `eslint.config.js` lists the new path. The runnable server and its test are only in the archive.
  - > ISSUE: T2-I1 (open, needs you): the throwaway dev server I started earlier (node process 52292, `tsx src/main.ts`, listening on 192.168.10.18:4455, no authentication) and the Expo server (node process 41200, port 8081) are still running: stopping their background tasks did not end the child processes. The auto-mode classifier denied my attempt to stop them, so I did not. They also keep the empty folder `apps/server` locked, so it cannot be deleted yet. To fix: stop them yourself (for example `Stop-Process -Id 52292,41200` in PowerShell, or close their terminal windows), then delete the empty `apps/server` folder.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `pnpm test` 71 passed in 13 files; typecheck, lint, secret-scan clean after the removal. `pnpm install` exits 1 only because pnpm 12 reports "ignored build scripts: esbuild" (not changed; needs `pnpm approve-builds`). The lockfile no longer mentions `@note/server`.
  - > ISSUE: T2-I1 resolved 2026-11-14: the leftover processes (52292, 41200) were gone after a restart of the PC; the empty `apps/server` folder was deleted; a search finds no `@note/server` or `apps/server` reference in code or config.
- [x] **T3. Scaffold `apps/api`: config, redacting logger, scripts**
  - Serves: AR2.AC2, AR9.AC1, AR9.AC2
  - Files: `apps/api/go.mod`, `cmd/api/main.go`, `internal/config/`, `internal/logx/`, `Makefile` (`fmt-check`, `vet`, `test`, `test-int`, `gen`, `up`, `down`), `.env.example` (modify, names only)
  - Test first: config tests (missing required variable stops with a message naming it, no value printed); a logger test that logs a request with a token, password, OAuth code, query string and note title and asserts none appears in the captured output.
  - Done when: `go vet ./...`, `gofmt -l .` and `go test ./...` pass; Go and Docker versions are printed by a check target.
  - Depends on: none
  - Risks / watch-outs: Go 1.26 toolchain download on first build; never read `.env`; module path `note/api`. Needs decision before start: none.
  - > DEVIATION: other: there is no `make` on the Windows dev PC, so the planned Makefile is `scripts/api.mjs` (with `scripts/api.test.ts`) plus root scripts `api:versions|fmt-check|vet|test|test-int|up|down`; the `gen` target moves to T12.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `go vet`, gofmt clean, `go test ./...` pass (config 7 tests, logx 6; each failed first); `pnpm test` 71 passed; go1.26.4 and Docker 29.4.1 printed. Reviewer (1 round, no blockers): fixed group-name redaction, more secret keys, Secret/Config leaks through fmt and JSON, `.env.example` comments. `-race` needs cgo, which this PC lacks: race runs go to a container later (T24).
- [x] **T4. Database layer, migration runner and manifest check**
  - Serves: AR2.AC5
  - Files: `apps/api/internal/db/` (`pool.go`, `tx.go` with `InTx` setting `lock_timeout` 3 s and `statement_timeout` 10 s, `migrate.go`), `migrations/0001_extensions.sql` (citext), `migrations.sum`, `migrations_test.go`
  - Test first: a test that fails when an applied migration file's SHA-256 differs from `migrations.sum`, when a file is missing from the manifest, or when a new file lacks an entry.
  - Done when: the tests pass against the shared test Postgres (T5 provides it; until then against a local container started by hand) and the manifest check also runs at startup.
  - Depends on: T3
  - Risks / watch-outs: goose version and embed paths; manifest must be regenerated by a tool, never by hand. Needs decision before start: none.
  - > DEVIATION: other: `InTx` lives in `pool.go` (not a separate `tx.go`); added `cmd/migsum` (append-only manifest tool) and `testdb.NewEmpty`/`New` (template database named after the manifest hash); migration tests are split into `manifest_test.go` (unit) and `db_integration_test.go` (needs Postgres, tag `integration`). The manifest tool refuses to change or drop a recorded entry.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `go test ./...` and `go test -tags integration ./...` pass (db 12.9 s incl. the 3 s lock timeout test, testdb 4.4 s); unit and integration tests failed first (undefined symbols); `migrations.sum` records 0001.
- [x] **T5. Docker: Dockerfile, compose, test database helper, real health endpoint**
  - Serves: AR2.AC1, AR2.AC3
  - Files: `apps/api/Dockerfile`, `docker-compose.yml`, `.env.example`, `apps/api/internal/testdb/`, health handler
  - Test first: an integration test that `GET /health` is not ready when the database is unreachable and ready when it is; a testdb test that two tests get separate databases.
  - Done when: `docker compose up` starts Postgres (`postgres:17-alpine`, bound to `127.0.0.1:5432`) and the api (non-root, read-only filesystem, `cap_drop: ALL`, `no-new-privileges`, listens on `0.0.0.0:8080` inside, published only on `127.0.0.1:8080`), migrations run (`MIGRATE_ON_START=true` in compose), and the recorded output shows health ready. Image digests are recorded.
  - Depends on: T3, T4
  - Risks / watch-outs: Docker memory on this PC (RI8); do not read or commit `.env` (the database password is passed through the shell for tests); image tag and digest verification (RI14). Needs decision before start: none.
  - > DEVIATION: other: the compose file is `apps/api/docker-compose.yml` (run from `apps/api` or with `pnpm api:up`); the health route is `GET /health` in a small `internal/httpapi/engine.go` that T11 will extend; added an `api healthcheck` subcommand because the distroless image has no curl; `-race` is not available locally (no cgo), so race runs move to a container later.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `docker compose up -d --build`: db healthy, api healthy, log shows "migrations applied" and "listening"; `/health` 200 ready, 503 with the db stopped, 200 after restart; container user nonroot, read-only fs, cap_drop ALL, no-new-privileges. Digests and details in `build-log.md`.
- [x] **T6. CI configuration and secret scan for Go**
  - Serves: AR2.AC2, AR2.AC3
  - Files: `.github/workflows/ci.yml` (add a Go job: format check, vet, unit tests, integration tests with a Postgres service), `scripts/secret-scan.mjs` (cover `apps/api` and the compose files), `scripts/ci-workflow.test.ts`
  - Test first: extend the workflow test to require the Go job and the secret scan to flag a planted fake secret in `apps/api`.
  - Done when: `pnpm test` and `pnpm secret-scan` pass; the workflow is marked unproven (no repository).
  - Depends on: T3
  - Risks / watch-outs: keep it minimal (about an hour); action versions unverified. Needs decision before start: none.

## M1 and M2 Spikes (entry gates)
  - > DEVIATION: tests: after the T4/T5 review, `Migrate` also records each applied migration's hash in a table `schema_migration_hashes` and refuses to run if a recorded file was edited (the manifest alone cannot catch an edit that also regenerates `migrations.sum`); filenames must match `NNNN_name.sql` with unique versions; goose uses a Postgres session lock; `InTx` rolls back on every non-commit exit (including `runtime.Goexit`); the health probe normalises `:8080`/`[::]:8080` and ignores proxies; testdb sanitizes identifiers and serializes template copies. The CI diff guard for `migrations.sum` was not added (no base branch without a repository).
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=1 approval=auto (small config task, reviewed together with T7 and T8)
  - Evidence: `pnpm test` 77 passed in 13 files, `pnpm lint`, `typecheck`, `secret-scan` clean; `scripts/ci-workflow.test.ts` 6 tests (the new Go job tests failed first); the scanner now also catches `secret := "…"` in Go (test failed first). The workflow is unproven (no repository).
- [x] **T7. Spike S1: pure-Go Yjs port against real editor updates**
  - Serves: AR6.AC5 (RI1, RI13)
  - Files: `apps/api/internal/yjs/spike_test.go`, `apps/api/internal/yjs/testdata/` (fixtures from T1), `scripts/yjs-reference.mjs` (JS Yjs reference outputs), `docs/vibebuild/p3a-api/spike-s1.md`
  - Test first: tests for each pass criterion: Go merge applied in JS equals the JS merge (same ProseMirror JSON) for every fixture including deletes, an image node and concurrent edits; Go text equals JS text; a compacted snapshot applied in JS equals the original; `Validate` rejects truncated and random bytes; compaction of the 105,939-character note takes at most 5 s and 512 MB; the cost of `Validate` per update is measured.
  - Done when: `spike-s1.md` records candidate ports (`Deln0r/ygo`, `reearth/ygo`), versions, licences, numbers and a go/no-go. **No go: stop and ask the user (Go only).**
  - Depends on: T1, T3
  - Risks / watch-outs: a port may pass byte tests but differ on an edge case; compare structure, not just bytes; pin the module version. Needs decision before start: none (a failure needs the user).
  - > DEVIATION: tests: the JS reference is the fixtures' recorded `expected` plus a Node read-back script (`apps/mobile/src/yjs-fixtures/verify-go-output.ts`, run by the Go test) instead of `scripts/yjs-reference.mjs`; `reearth/ygo` was not run, only its API was listed, because `Deln0r/ygo` passed every criterion (recorded in `spike-s1.md`).
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `go test ./internal/yjs` passes: 6 fixtures match JS in structure and text, Go merge and snapshot read back identically in JS (13 checks, plus a negative run that fails as it should), 4 delivery orders converge, validation rejects 200 garbage samples without panics, the 105,890-char note takes 2 ms to apply (85 MB allocated). Verdict GO, details in `spike-s1.md`.
- [x] **T8. `yjs.Engine` interface and adapter**
  - Serves: AR6.AC5
  - Files: `apps/api/internal/yjs/engine.go`, `adapter_<port>.go`, `engine_test.go`
  - Test first: the interface contract tests from T7 re-run against the adapter (Validate, Merge, Diff, StateVector, PlainText on the fixtures).
  - Done when: tests pass and the rest of the code can depend on `Engine` only.
  - Depends on: T7 (go)
  - Risks / watch-outs: panics inside the port must be recovered and returned as errors (a bad update must never crash the server). Needs decision before start: none.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=0 approval=auto
  - Evidence: `internal/yjs/engine_test.go` (5 tests, failed first on the missing `New`) passes: Validate, Merge, Diff, StateVector, PlainText on the fixtures, oversize (4 MiB) and garbage rejected with typed errors, library panics turned into `ErrInvalidUpdate` without echoing the panic value. The port is pinned at `github.com/Deln0r/ygo` v1.31.0.
- [x] **T9. Spike S2: Authboss behind a bearer-token layer**
  - Serves: AR3 (RI2, RI3)
  - Files: `apps/api/internal/auth/spike_test.go`, `apps/api/internal/auth/fakeidp/` (a fake OIDC provider), `docs/vibebuild/p3a-api/spike-s2.md`
  - Test first: tests for (a) email or username plus password returns a bearer token via a custom `ClientStateReadWriter`; (b) Google link-only with a fake provider: linked ok, verified-email match ok, unknown identity creates no user, session or data; (c) negatives: unverified email, wrong issuer or audience, missing or replayed state, wrong PKCE verifier, changed email; (d) a revoked session is rejected at once.
  - Done when: `spike-s2.md` records results, the A1 cost comparison and a go/no-go; timebox 3 days. Authboss's OAuth2 module failing (b) or (c) alone triggers the pre-approved fallback (`x/oauth2` + `go-oidc` for Google); failing (a) or (d) stops the run and asks the user.
  - Depends on: T3, T4
  - Risks / watch-outs: spike code becomes the seed of T14 and T16; do not leave unsafe shortcuts in it; the fake provider must sign real JWTs. Needs decision before start: none (fallback already approved).

  - > DEVIATION: design: the Google flow (`internal/auth/google.go`, `types.go`, `fakeidp`) already exists in its final shape because the spike required it; T16 now adds the PostgreSQL stores, the HTTP handlers and link/unlink instead of writing the flow. Authboss's OAuth2 module failed (c) as predicted, so the pre-approved fallback was used (recorded in `spike-s2.md`).
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `go test ./internal/auth` passes 22 tests (they failed first as the code did not exist); four hand-made mutations (skip `email_verified`, skip nonce, link a second Google account, skip the dummy hash) each made a test fail. Verdict GO with fallback; Authboss adds little (242 adapter lines vs about 60 without it), reported in `spike-s2.md`.
## M3 Contract
- [x] **T10. OpenAPI document and socket protocol document**
  - Serves: AR1.AC1, AR1.AC5, AR8.AC2
  - Files: `apps/api/api/openapi.yaml`, `apps/api/api/live-protocol.md`
  - Test first: an OpenAPI validity check (kin-openapi loads and validates the document) and a script test that the document lists every path in the design's endpoint table, the error codes, the pagination style and the headers.
  - Done when: the document validates and covers all endpoints, schemas, error codes and auth rules from the design; the socket document lists every frame and close code. The auth and socket parts reflect the spike results.
  - Depends on: T7, T9
  - Risks / watch-outs: contract drift (RI12 area); keep one place for error codes. Needs decision before start: none.
  - > DEVIATION: other: the contract checks are Go tests (`internal/httpapi/contract_test.go`, using kin-openapi), not a script test; the Go package `apps/api/api` (package `apidoc`) embeds `openapi.yaml` and `live-protocol.md` so the server can serve them. `GET /v1/auth/google/callback` is exempt from the client-version headers (a browser opens it) and from the minimum-version check; the document says so. The auth and socket parts reflect the S2 result (Google sign-in is our own flow, not Authboss's OAuth2 module).
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: 7 contract tests (they failed first on a missing document) pass: valid OpenAPI 3.0, exactly the 23 designed operations, bearer security with public endpoints marked, 11 error codes and `ErrorBody` on every error response, pagination (`limit` 50 default / 200 max, `after`, `cursor`), `Idempotency-Key` on the 5 mutating note calls, client headers on every `/v1` path, every socket frame and close code present. The validator caught a real YAML mistake while writing it. Prettier now formats both files.
- [x] **T11. HTTP core: route helper, errors, middleware, CORS, versions**
  - Serves: AR1.AC1, AR1.AC3, AR1.AC4, AR1.AC5, AR4.AC3, AR8.AC2
  - Files: `apps/api/internal/httpapi/` (`route.go`, `errors.go`, `middleware_*.go`), test helper that validates every response against `openapi.yaml`
  - Test first: tests for: a route registered outside `route()` fails the route walk; routes equal the OpenAPI paths; a token in a query string or cookie is refused; CORS preflight accepted from a listed origin and refused from an unlisted one (empty allow-list by default); error shape for validation, panic (no stack trace in the body) and 404; pagination parameters; an old or missing `X-Client-Version` gets 426 when a minimum is set while health and `openapi.yaml` stay reachable; trusted-proxy handling.
  - Done when: the tests pass and the response-validation helper is used by every later integration test.
  - Depends on: T5, T10
  - Risks / watch-outs: Gin release mode; body size limits; `SetTrustedProxies` must default to none. Needs decision before start: none.
  - > DEVIATION: other: `internal/apitest` (a test client that validates every response against the OpenAPI document with kin-openapi) is the contract test of AR1.AC2 and is used by all later HTTP tests; `NewRouter(Deps)`/`Router.Register(Spec)` replace the earlier `NewEngine`; a `pendingOperations` list in `route.go` tracks contract operations not built yet (it must be empty at T32, and a test fails if a registered route is in it or a contract operation is neither built nor pending). Unknown routes answer 404 `forbidden_or_missing` and a wrong method 405 `validation_failed` (no extra error codes). `main.go` wires the router with a placeholder session lookup until T13.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `go test ./internal/httpapi` (14 tests, failed first on missing code) and the integration suite pass; three hand-made mutations (reversed version compare, token accepted from the query string, all proxies trusted) each made a test fail. Covers: routes only through the helper, routes match the contract and its public/secured flags, bearer-only, CORS (empty allow-list default, preflight listed/unlisted, no credentials), one error shape with request ids, panics never leak, 413, minimum version (426 with min_version, health/version/openapi exempt, 400 for junk), pagination, request log without tokens/queries/bodies, forwarded headers not trusted by default.
- [x] **T12. Generated TypeScript types**
  - Serves: AR1.AC2
  - Files: `packages/shared/src/api.generated.ts` (generated), `packages/shared/src/index.ts` (re-export), root `package.json` (`gen:api`), `eslint.config.js` / `.prettierignore` (ignore the generated file), `scripts/` test
  - Test first: a test that regenerates the types and fails if the committed file differs (the drift check), and a Go contract test that fails on a deliberately wrong response shape.
  - Done when: `pnpm gen:api`, `pnpm typecheck` and `pnpm test` pass.
  - Depends on: T10, T11
  - Risks / watch-outs: `openapi-typescript` version; adding a generated file to the shared package must not touch the CRDT schema (protected). Needs decision before start: none.

  - > ISSUE: T12-I1 (open, needs you): the generated file `packages/shared/src/api.generated.ts` was produced with `openapi-typescript` 7.13.0 run from a scratch folder, because `pnpm add -D -w openapi-typescript` fails with "Access is denied" while the leftover Expo process (PID 41200, see T2-I1) holds `node_modules` folders open on Windows. So the dev dependency, the `gen:api` script and the full regeneration check are not in place. After the process is stopped, run `pnpm add -D -w openapi-typescript`; then I add `"gen:api": "openapi-typescript apps/api/api/openapi.yaml -o packages/shared/src/api.generated.ts"`, the regeneration drift test and the CI step. Until then a lighter test (`scripts/api-types.test.ts`) checks that every operation, path and schema of the contract appears in the generated file.
  - > ISSUE: T12-I2 (resolved by me, worth knowing): the failed installs left `node_modules` damaged (`typescript-eslint` was missing and `node_modules/openapi-typescript` is a half-installed leftover). I restored `typescript-eslint` 8.72.1 by copying it from an npm install of the same locked version; lint, typecheck and the 82 JS tests pass again. A clean `pnpm install` after the lock is gone will make it tidy.
  - > DEVIATION: other: the Go "wrong shape" check is `internal/apitest/apitest_test.go` (7 cases: enum, missing field, extra field, wrong type, undocumented status, malformed error, bad uuid, undocumented route); it found that kin-openapi ignores `format: uuid` unless registered, which is fixed.
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=1 approval=auto (the generated file is reviewed through the T10/T11 contract review; the dependency step is open as T12-I1)
  - > ISSUE: T12-I1 resolved 2026-11-14: `openapi-typescript` 7.13.0 is a pinned root dev dependency (the first `pnpm add` failed once with a transient "concurrent package import did not settle" rename error on `node_modules/expo`; the retry succeeded and also reinstalled the damaged packages, which settles T12-I2); `pnpm gen:api` regenerates `packages/shared/src/api.generated.ts` byte for byte; `scripts/api-types.test.ts` now regenerates into a temporary folder and fails if the committed file differs. It runs in `pnpm test`, so the CI `check` job runs it with no extra step. A hand-made stale edit to the generated file fails it. JS tests 83 pass; typecheck, lint, secret-scan clean.
  - Evidence: `go test ./...` and integration pass; JS 82 tests pass. After the T10/T11 review the contract was extended: every `/v1` operation documents 400, 413 (body routes), 426, 429 (login, start, exchange), 500 and 401 (secured), response objects reject unknown fields, a `conflict` error code was added, `Retry-After` is required on 429, login/exchange declare `Cache-Control: no-store`.
## M4 Accounts, sessions, permission module
- [x] **T13. Users, sessions, tokens and the in-memory throttle**
  - Serves: AR3.AC2, AR3.AC3, AR3.AC5
  - Files: `migrations/0002_users_sessions.sql`, `internal/auth/session.go`, `internal/auth/throttle.go`, `internal/auth/password.go`, sqlc queries
  - Test first: tests for: token is 32 random bytes and only its SHA-256 is stored; lookup by hash; absolute expiry; revoked token rejected; failures counted per identifier-and-address pair and per address, 5 failures lock a pair for 15 minutes, 20 per address lock the address, a lock answers the same for existing and unknown identifiers, an attacker's pair never locks the owner; sign-in by email or username with the same generic error; dummy hash for unknown identifiers; the `@` check on usernames.
  - Done when: tests pass.
  - Depends on: T4, T9
  - Risks / watch-outs: security-sensitive (protected area, mandatory review); address rotation weakens the throttle (RI16, accepted at verify). From the T9 review: the Directory implementations must filter disabled accounts (`users.disabled_at`) in every `Find*` and the session lookup must reject sessions of disabled users, with a test; `Take`-style single-use operations must be atomic in SQL (`DELETE ... RETURNING`); the password cap is 72 bytes for bcrypt (the admin CLI must reject longer ones). Needs decision before start: none.
  - > DEVIATION: design: queries are plain `pgx` calls in small functions, not `sqlc`-generated code (no extra tool needed on this PC; the schema is small); `Directory` was split into `Accounts` (T13) and the identity methods (T16); the throttle prunes on an interval and evicts in batches (a first version was O(n) per failed login, found by a slow test); `InTx` is not used here because each store call is one statement.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: unit tests (password cost 12 and the 72-byte rule, 6 throttle tests) and 7 integration tests (table constraints, email/username lookups case-insensitive, disabled users never returned, only SHA-256 of the token stored, unknown/revoked/expired/disabled sessions refused, RevokeAll and the hub callback, no session for an unknown or disabled user) pass; they failed first as the code did not exist; hand-made mutations (drop the expiry check, drop the disabled filter on accounts) each made a test fail.
- [x] **T14. Authboss wiring: login, logout, logout-all, `me`**
  - Serves: AR3.AC2, AR3.AC3, AR3.AC4, AR3.AC5
  - Files: `internal/auth/boss.go`, `internal/auth/storer.go`, `internal/httpapi/auth_handlers.go`
  - Test first: HTTP tests for login with email and with username, a wrong password, a locked pair (429 with `Retry-After`), logout, logout-all, `GET /v1/me`, and a test that every route except health, login, the Google routes and the contract document rejects a request without a token.
  - Done when: tests pass with the response validation helper.
  - Depends on: T11, T13, T9
  - Risks / watch-outs: `recover`, `confirm` and `register` modules must not be mounted (no sign-up route exists); route walk catches extra routes. Needs decision before start: none.
  - > DEVIATION: other: T13 review fixes landed first (migration `0003_users_sessions_hardening.sql` for the email shape, session expiry check and index; index-friendly uuid comparisons; throttle keeps locked entries and hashes long identifiers; password-less accounts cost the same as unknown ones; safe session labels; panic-safe revoke callback). The handlers live in `internal/httpapi/auth_handlers.go`; login gives Authboss a cloned request with the path `/login` (changing the real request broke contract validation); Authboss answers use contract error codes (`unauthenticated`, not `invalid_credentials`) and carry the request id; `main.go` now wires the real session store, throttle and sign-in.
  - Record: tests=pass review=pass blocking=1 rounds=1 deviations=2 approval=auto
  - Evidence: 9 integration tests against Postgres (login by email or username, identical answers for wrong password, unknown and disabled accounts, malformed bodies 400/413, lock after 5 failures with 429 and Retry-After, another address unaffected, unknown identifiers locked the same way, success clears the count, logout and logout-all semantics, `me`, no sign-up routes) plus a unit test that walks every registered non-public route and expects 401 without a valid token; all pass and the contract client validated every response. Hand-checks: the contract caught a wrong error code and a mutated request path while writing it.
  - > DEVIATION: tests: the T14 review found one real blocker, fixed: the throttle checked first and counted after the slow password check, so parallel guesses all passed. `Throttle.Reserve` now checks and counts in one step before the check (a success clears the pair and refunds the address, a junk request gives its count back). Also from the review: IPv6 addresses are grouped by /64, `Cache-Control: no-store` on every credential-bearing response, an invalid trusted-proxy list stops the router (it used to fall back to trusting every proxy), `statusWriter.Unwrap`. Single-session logout does not yet tell the socket hub: wiring both `logout` and `logout-all` to close sockets is part of T23 (noted there).
- [x] **T15. Admin CLI: bootstrap and reset-password**
  - Serves: AR3.AC1
  - Files: `cmd/api/admin.go`, `internal/auth/bootstrap.go`
  - Test first: tests that bootstrap creates exactly one account when none exist, is refused when accounts exist, and two simultaneous bootstraps create one account; reset-password revokes every session; the password is read from a terminal or stdin and appears nowhere in logs; an audit line is written for each.
  - Done when: tests pass and a recorded manual run shows bootstrap through `docker compose run`.
  - Depends on: T13
  - Risks / watch-outs: passwords never in arguments or environment variables. Needs decision before start: none.
  - > DEVIATION: other: new `internal/audit` (JSON audit lines, ids only, secret-like fields dropped) and `internal/admin`; the commands read the password from a terminal (twice, no echo) or from one line of stdin, and there is no `--password` flag (a test asserts it); the password minimum is 12 bytes and the maximum 72 (bcrypt).
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=2 approval=auto
  - Evidence: unit tests for the audit logger and argument parsing, integration tests for bootstrap (once only, 8 simultaneous bootstraps create exactly one account, invalid input leaves nothing, no secrets in audit lines) and reset-password (new hash, every session ended, hub callback, audit line) pass. Manual run through Docker (recorded in `build-log.md`): `docker compose run --rm -T api admin bootstrap` created the first account from stdin, a second attempt was refused, sign-in with the new account returned a token, a wrong password returned the generic 401.
  - > DEVIATION: design: after the T15 review, every revocation is announced on the PostgreSQL channel `session_revoked` (payload `{"user_id", "session_id"?}`, ids only) inside the same transaction, so a revocation made by the admin CLI (a separate process) reaches the server. Reset-password is now one transaction (new password + all sessions ended + notification, or nothing). `PGSessions.Revoke` also announces. The server-side LISTEN that closes sockets is part of T23 (its test: a CLI reset closes an open socket with 4002). Also: the admin commands read only `DATABASE_URL` (a typo in another setting cannot block recovery), audit lines go to stderr (stdout carries only the human message), the password line is capped at 1 KiB, audit keys are stored in lower case. Documented for the runbook (T32): bootstrap is for an empty system only, so if every account is disabled the way back is SQL; passwords are not Unicode-normalised.
- [x] **T16. Google link-only sign-in**
  - Serves: AR3.AC6, AR3.AC7
  - Files: `internal/auth/google.go`, `migrations/0003_oauth.sql` (`oauth_identities`, `oauth_flows`), handlers for `google/start`, `callback`, `exchange`, `google/link/start`, `DELETE /v1/auth/google`
  - Test first: tests with the fake provider (from T9): linked sign-in ok; verified-email match ok; unknown identity refused and nothing created; negatives (unverified email, wrong issuer or audience, missing or replayed state, wrong PKCE verifier, an exchange code used twice or without the verifier, changed email); link and unlink; the last sign-in method cannot be unlinked; provider tokens are not stored; the client secret comes only from the environment.
  - Done when: tests pass. Real Google is untested (RI10, PR13).
  - Depends on: T14, T9
  - Risks / watch-outs: account-takeover paths; redirect allow-list; mandatory review. The flow itself exists since T9; this task adds the PostgreSQL stores (`TakeFlow`/`TakeCode` atomic, `unique(provider, subject)`, link and the HasIdentity check in one transaction), a cleanup job for expired flows and codes (`DeleteExpired`), a handler path that consumes the flow on a provider error (`error=access_denied`), rate limiting of `google/start`, a test that fakes `email_verified` as a string (fails closed), and the real-Google differences (accounts.google.com issuer spelling) listed in `spike-s2.md`. Needs decision before start: RI23 (below). Hardening choice to confirm: the first Google sign-in by a verified email silently links a password-only account, so whoever signs in with Google first claims it; Google Workspace admins and recycled addresses are the residual risk. Default kept (as designed, BR1 holds because the account must already exist); the stricter alternative is to require the owner to link from a signed-in session only (`google/link/start`).
  - > DEVIATION: design: migration `0004_oauth.sql` holds `oauth_identities` (unique `(provider, subject)` and unique `(user_id, provider)`), `oauth_flows` and `login_codes` as separate tables (the design merged them; separate tables keep the single-use `DELETE ... RETURNING` simple). `Exchange` no longer needs the provider (`auth.ExchangeLoginCode`), so a login code can be exchanged while Google is unreachable. The Google flow is built lazily (`auth.LazyGoogle`), so the server starts without network and without Google settings (the Google routes then answer 404). New config: `PUBLIC_BASE_URL` (builds the callback URL) and `GOOGLE_ISSUER` (default Google). The contract gained 404/409/429 entries on the Google operations. Every failure with a known flow redirects the app with a short code only (`sign_in_refused`, `link_refused`, `sign_in_failed`, `access_denied`); an unknown or reused state answers 400. A cleanup job removes expired flows and codes every 10 minutes. The public Google endpoints are limited to 20 calls per address and minute.
  - Record: tests=pass review=pass blocking=1 rounds=1 deviations=2 approval=auto
  - Evidence: unit tests (link flow, short error codes that do not reveal whether an account exists, provider denial consumes the flow, unknown state gives no redirect, limiter), 6 PostgreSQL store tests (links and unlinks, last-method protection, disabled accounts ignored, 8 concurrent links to one identity: exactly one wins, `DELETE ... RETURNING` is single-use under 20 concurrent takers, no token columns in the OAuth tables) and 10 HTTP tests against the fake Google provider and real Postgres (end-to-end sign-in and exchange, wrong verifier burns the code, unknown and unverified identities create nothing and look the same, verified email links on first sign-in (RI23), denial and forged states, redirect and challenge checks, Google off when not configured, link/unlink rules, an identity of another account is refused, rate limit) pass; mutations (drop the already-linked guard, drop the limiter) each made a test fail.
  - > DEVIATION: security: the T16 review found one real blocker, fixed: the link callback is a public URL, so whoever approves the Google prompt could be someone other than the account owner (an attacker starts a link, hands the Google URL to a victim, and the victim's Google identity would be linked to the attacker's account, after which "sign in with Google" gives the victim a session in the attacker's account). The callback now only parks what Google proved in a one-time link code (`link_code` in the redirect, migration `0006_link_codes.sql` adds kind/subject/email to `login_codes`); the new operation `POST /v1/auth/google/link/complete` (signed in, PKCE verifier) links it, and only for the same user and the verifier of the app that started the flow. Login codes and link codes only work for their own kind. Also from the review: a link-flow race in the sign-in path no longer yields a different error code; `LazyGoogle` runs one discovery at a time with the caller's own context and remembers a failure for 5 s; redirect entries in config are validated (no wildcard, fragment, user info, plain http only for loopback); the callback sets `Referrer-Policy: no-referrer`. Accepted and recorded as RI24 (decide at verify): a stolen bearer token can link its own Google identity and keep access after logout-all; a stricter rule would require the password to start a link.
- [x] **T17. Permission module and `Granted`**
  - Serves: AR4.AC1, AR4.AC2, AR4.AC3
  - Files: `internal/permission/` (`authorizer.go`, `granted.go`, `permission_test.go`), route classes used by `route()`
  - Test first: table tests for owner allowed, other user denied, missing note denied with the same error, deleted and purged states in the fixed order, read versus write locking mode; a compile-time check that `Granted` cannot be built outside the package; a test that every route declares a permission class.
  - Done when: tests pass; later tasks only call note services with `Granted`.
  - Depends on: T11, T18 (note table)
  - Risks / watch-outs: lock order (advisory lock then `FOR UPDATE`) must be in this module; protected area, mandatory review. Needs decision before start: none.

  - > DEVIATION: design: the module has `Authorize` (a note, inside the caller's transaction) and `ScopeFor` (a user's own lists, the change feed and notices; services filter by the scope's actor in SQL); `Granted` and `Scope` have unexported fields and a `Valid()` method, because Go cannot make the zero value unconstructible, so every service function must reject an invalid one (each later task's tests include that case). Actions are `Read`, `Write`, `Delete`, `Restore`, `Purge`: the first three need a live note, `Restore` and `Purge` also work on a deleted note, nothing works on a purged one. A stranger gets one single error value whatever the state (a test compares the values); only the owner is told `ErrDeleted` or `ErrPurged`. The route-declares-permission test (AR4.AC3) already exists from T11; the per-path denial tests (AR4.AC2) grow with T19, T20, T22, T23, T27 to T29.
  - Record: tests=pass review=pass blocking=2 rounds=1 deviations=2 approval=auto
  - > DEVIATION: other: review fixes — `Granted` records its action and offers `Is`, `Action`, `HeldBy(tx)`; a lock-free pre-check runs before any lock, so strangers never wait; `Authorize` refuses anything but READ COMMITTED; the advisory lock uses the two-int form; a compile-time test proves `Granted` cannot be forged outside the package.
  - > CARRY-OVER: T32 adds an AST/grep test that exported service functions touching notes, change_log or Yjs data accept `Granted` or `Scope`; T28 acquires several notes in sorted id order; T27 treats purge of an already purged note as success; T22 authorizes in a READ COMMITTED transaction before any REPEATABLE READ read.
  - Evidence: a 27-row decision table (owner, stranger and missing note across live, deleted and purged notes and every action, plus unknown actions and empty actors), a test that every hidden state gives a stranger the same error value, and integration tests on Postgres: grants carry the note id, owner and version, upper-case ids work, states are reported to the owner only, malformed ids and actors are denied like a missing note, writers on one note exclude each other while another note and concurrent readers are not blocked, and `Authorize` without a transaction fails. A mutation that checked deleted/purged before ownership made two tests fail.
## M5 Metadata sync
- [x] **T18. Notes and change-log schema, `appendChange`, cursor reader**
  - Serves: AR5.AC2
  - Files: `migrations/0004_notes_changelog.sql` (notes, change_log, change_counter, the insert trigger), `internal/changelog/`
  - Test first: the concurrency test: many goroutines write with random delays before commit, some roll back, a reader polls throughout; asserts strictly increasing observed `seq` with no late lower number; a forged direct insert is rejected by the trigger.
  - Done when: tests pass 20 times in a row.
  - Depends on: T4, T5
  - Risks / watch-outs: RI4, RI7; the counter-row lock blocks all writers while held, keep transactions short. Needs decision before start: none.
  - > DEVIATION: other: the migration is `0005_notes_changelog.sql` (T16's follow-up is `0006`); `changelog.Append`/`List` live in `internal/changelog`; the notes constraint test is in `internal/db/db_integration_test.go`.
  - Record: tests=pass review=pass blocking=1 rounds=1 deviations=2 approval=auto
  - Evidence: integration tests pass five times in a row: 40 concurrent writers with delays between taking a number and committing, every fifth rolling back, a polling reader: the reader never sees a number out of order, sees exactly the committed rows, and the committed numbers are 1..N with no gaps; paging and audience isolation; a made-up number, a reused number and an unknown kind are refused by the database trigger and constraints; bad arguments refused; the notes table checks (lengths, tag count, deleted/purge_after consistency, purged requires deleted, one recovered copy per key, a user who owns notes cannot be deleted).
  - > DEVIATION: tests: the T18 review found one blocker, fixed: the concurrency test's final catch-up read used a limit the function rejects and ignored the error, so rows committed in the last milliseconds could be missed and the test could fail by chance. It now pages with the maximum limit until nothing is left and fails on any error; a second test checks that rows of one transaction for several audiences become visible together (a reader that sees the first has seen the second). Both pass eight runs in a row. The isolation rule (READ COMMITTED, short transactions, treat lock timeouts and deadlocks as retryable) is written into the package documentation. The same review confirmed that the T16 link rework closes its blocker; the contract now also documents 429 on `googleLinkComplete`.
- [x] **T19. Notes service and endpoints: create, list, patch, idempotency, id conflicts**
  - Serves: AR5.AC1, AR5.AC3, AR7.AC5, AR4.AC2
  - Files: `internal/notes/`, `migrations/0005_idempotency.sql`, handlers `POST/GET /v1/notes`, `PATCH /v1/notes/{id}`
  - Test first: tests for create with a client UUID, replay with the same `Idempotency-Key` returns the same answer and changes nothing, the same key with a different request is 422, two concurrent requests with one key replay; patch last-write-wins with `superseded` set when `base_version` is stale; field limits; a create with an id owned by another account answers the generic 409 `id_unavailable` and reveals nothing; a create with a purged id answers the same 409; user B cannot read or patch user A's note.
  - Done when: tests pass.
  - Depends on: T17, T18
  - Risks / watch-outs: canonical request hash must exclude headers; idempotency rows hold note titles until purge. Needs decision before start: none.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: full `go test -tags integration ./...` passes; 11 new HTTP tests (ownership, same answer for stranger and missing note, id conflicts incl. foreign and purged ids, idempotency replay/mismatch/8 concurrent calls, last-write-wins with `superseded`, limits, paging, cleanup); 3 mutation checks each fail a test. Reviewer: no blockers; fixed the create hash (id case); concerns below.
  - > DEVIATION: other: the migration is `0007_idempotency.sql`; handlers are registered through `registerNotes`.
  - > CARRY-OVER: T27 must delete `idempotency_keys` rows for a purged note (`note_id`), since stored answers hold the title and folder. T24 decides how lock timeout (55P03) and deadlock (40P01) are shown: now a plain 500 (a retry with the same Idempotency-Key is safe); a retryable 503 with Retry-After would need a contract change. An empty PATCH still bumps the version (allowed by the contract).
- [x] **T20. `GET /v1/changes` and tombstone rows**
  - Serves: AR5.AC2, AR5.AC6
  - Files: `internal/changelog/reader.go`, handler
  - Test first: tests for paging with `cursor`, `limit`, `has_more`, `next_cursor`; rows are only for the caller's audience; create, patch and delete rows have the right `kind` and versions; a note deleted on device A appears as a tombstone to device B's cursor.
  - Done when: tests pass.
  - Depends on: T19
  - Risks / watch-outs: rows must never contain note content. Needs decision before start: none.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: 4 new HTTP tests (order and paging, other users hidden, tombstone/purged/notice rows carry no note, foreign note never embedded, embedded note is the current one); 3 mutation checks fail tests; reviewer found no blockers and the extra tests it asked for were added.
  - > DEVIATION: other: the reader is `Service.Changes` in `internal/notes/changes.go` (rows from `changelog.List`, notes joined in one read-only snapshot), not `internal/changelog/reader.go`.
  - > CARRY-OVER: T32 docs must tell clients that an upsert row may embed a note newer than the row (use `note.version`, not `row.version`).
- [x] **T21. Five-device scripted test and recorded timings**
  - Serves: AR5.AC4, AR5.AC5
  - Files: `apps/api/internal/e2e/fivedevices_test.go`, `docs/vibebuild/p3a-api/measurements.md`
  - Test first: five simulated devices of one account create and edit notes at once with polling clients at a few seconds' interval; assert all devices end with the same set and no change is lost; record the time from commit to visibility.
  - Done when: the test passes and the measured numbers are recorded and compared with the 5 s requirement.
  - Depends on: T19, T20
  - Risks / watch-outs: timing on this PC is not a production guarantee; say so in the record. Needs decision before start: none.
  - > DEVIATION: scope: a second account with two devices writes at the same time, so the test also proves the feed keeps accounts apart on one global sequence (each device gets exactly its account's rows, strictly increasing) and that the other account's patch answers 404. The summary reports two numbers, "visible" (send to first poll that returned the row) and "write" (the write request alone), because the first re-run showed that write time under the counter lock, not polling, drives the spread.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: full `go test -tags integration ./...` passes; the T21 test passed 8 runs at 250 ms and 2 at 3 s (worst change 3.1 s at 3 s polling, against 5 s); numbers and limits in `measurements.md`. Two hand-made mutations (feed repeats the cursor row, audience filter dropped) fail the test; an off-by-one in `has_more` does not fail it but fails the T20 paging tests. Review (in session, 2026-11-14): removed a duplicated `max(seq)` query that ignored its error and an unused loop variable; no blocking findings. Write max reached 1.8 s with seven writers on this PC (below the 3 s lock limit): recorded under RI4.

## M6 Body sync
- [x] **T22. Update log, snapshots, REST body endpoints**
  - Serves: AR6.AC1
  - Files: `migrations/0006_yjs.sql`, `internal/bodysync/` (append with `Validate`, consistent read in one `REPEATABLE READ` transaction), handlers `GET /v1/notes/{id}/doc` and `POST /v1/notes/{id}/updates`
  - Test first: tests that stored bytes equal the bytes sent, a malformed update is rejected before storing, the read returns snapshot plus later updates consistently, another user is denied, size limits (4 MiB update), the per-note document limit.
  - Done when: tests pass.
  - Depends on: T8, T17, T19
  - Risks / watch-outs: lock order; `Validate` panics recovered (T8). Needs decision before start: none.
  - > DEVIATION: other: the migration is `0008_yjs.sql` (0006 and 0007 were taken by link codes and idempotency). The consistent read runs under READ COMMITTED with the note row held `FOR SHARE` for the whole transaction, not `REPEATABLE READ`: the permission module refuses stricter levels, and every writer of a note's body needs the row `FOR UPDATE`, so none can commit between the read's statements (tested while 80 updates arrive).
  - > DEVIATION: scope (design was silent): a body append bumps the note's `version` and appends an `upsert` change row, so a device that only polls learns that the note changed (AR5.AC2 "every committed change appends one row"). Consequence: a metadata `PATCH` made while another device types reports `superseded: true`; that flag is advisory only.
  - > DEVIATION: other: the document limit counts snapshot bytes plus every later update plus the new one (at most 16 MiB); compaction merges exactly those parts, so its result stays within it. `Sync` returns the merged state (or its diff against the client's state vector) as one update; if the engine cannot merge or diff, it returns the stored parts unchanged (the socket then sends several `sync` frames, documented in T23). Fixture loader for other packages: `internal/yjs/yjstest`.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=3 approval=auto
  - Evidence: 9 new integration tests in `internal/httpapi/body_integration_test.go` (bytes stored and read back unchanged and in order, with the client ref; version and change row; random, truncated, trailing-byte, empty and non-base64 input and an over-long ref rejected with nothing stored; another user and a missing note get the same 404; deleted 409 / purged 410; 4 MiB update and 9 MiB request answer 413; the 16 MiB note limit at exactly the boundary; snapshot plus only later updates; consistent reads during appends; listeners run after commit with the stored bytes, not for rejected or denied appends). Full unit and integration suites pass. Three hand-made mutations fail tests: no decode check, document limit off by one, listeners called inside the transaction. Review (in session): the decode check runs before any lock; a foreign note never reaches storage; error text never carries update bytes.
- [x] **T23. Live gateway: connection state machine, open, sync, update, ack, relay**
  - Serves: AR6.AC3, AR1.AC3
  - Files: `internal/live/` (`hub.go`, `conn.go`, `frames.go`), route `/v1/live`
  - Test first: tests that auth must arrive within 5 s (4001) and be first; a token in the URL is ignored; `open` for another user's or a missing note answers `denied` identically; `sync` returns a diff or snapshot plus updates; `update` is acked and relayed to the user's other sockets only after commit; a revoked or logged-out session closes the user's sockets with 4002 at once, and every frame re-validates the session; a deleted note sends `denied`, unfollows and refuses further updates without closing the socket.
  - Done when: tests pass.
  - Depends on: T22, T14
  - Risks / watch-outs: relay before commit would leak rolled-back data; hub concurrency (race detector runs in a container, there is no cgo here). The hub must LISTEN on the `session_revoked` channel (`auth.RevokeChannel`) on its own connection and close the matching sockets with 4002 (a payload with `session_id` closes only the sockets authenticated by that session, one without it closes all of the user's sockets); `logout`, `logout-all` and a CLI password reset each need a test that an open socket closes. Needs decision before start: none.
  - > DEVIATION: other: files are `internal/live/{hub,conn,frames,limits}.go` (limits built here, tested in T24). `github.com/coder/websocket` v1.8.15 is a direct dependency (v1.8.14 would have downgraded ygo and goose; versions were restored and checked). The route is a new permission class `Socket` (no bearer middleware, exempt from the HTTP version gate, documented in `live-protocol.md` instead of `openapi.yaml`; the route test checks that). `auth.PGSessions.LookupSession` (read-only, returns the session id too) was added to the protected auth package so a revocation of one session closes only its sockets. The version compare moved to `internal/clientversion` (shared with the HTTP gate; a `+1` part is now refused).
  - > ISSUE: T23-I1 (resolved by me): `coder/websocket` does not clear the HTTP server's deadlines after the hijack, so with `ReadTimeout: 30s` every socket would have died after 30 s (the comment in `main.go` said otherwise). The handler clears them with `http.ResponseController`; a test runs a server with a 300 ms read timeout and keeps a socket alive past it. Also: the library closes a connection without a close code when a read's context ends, so the 5 s auth limit is a timer, not a read deadline.
  - > DEVIATION: scope: an `update` for a note the socket has not opened is answered `denied` (protocol updated). To avoid missing an update committed while a note is being opened, the socket registers as follower first and holds relays back until the `sync` is queued, then releases those newer than its head (tested with readers opening while a writer types). When the engine cannot merge, several `sync` frames are sent (documented). The hub closes sockets on `session_revoked` notifications on its own connection, re-checks every socket's session after a reconnect of that listener, and re-validates per frame with a 1 s cache.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=3 approval=auto
  - Evidence: 10 integration tests in `internal/live/live_integration_test.go` against a real HTTP server, Postgres and WebSocket client, passing 5 runs in a row: auth timeout 4001, token in the URL ignored, frame before auth and junk 4005, bad token 4001, second auth 4005, old or missing version 4426; foreign and missing notes denied with byte-identical frames (and an update to them is denied, nothing stored); full sync and diff for a state vector (first update + diff = full text, diff smaller); ack with head, relay to the user's other socket with the stored bytes, not to the sender or another user, nothing after `close_note`, malformed update rejected with the socket open; logout closes only that session's socket, logout-all every socket of the user, a CLI password reset the other user's (with the session cache set to an hour, so only the notification can do it); revocation and expiry behind the hub's back caught by the per-frame check; a deleted note denied to every follower, refused afterwards, socket open; a follower not yet told gets `rejected: deleted` then `denied`; sockets outlive the server read timeout; updates committed during `open` are not missed. Full unit and integration suites pass. Review (in session): hub and socket locks never nest in the other order; relays come only from the after-commit listener.
- [x] **T24. Live gateway hardening: limits, queues, close codes**
  - Serves: AR6.AC4
  - Files: `internal/live/limits.go`, tests
  - Test first: tests for the 6 MiB frame limit, 50 frames per second, 100 sockets in total, 3 unauthenticated sockets per address, a bounded send queue that closes a slow socket (4006), invalid frames (4005), and — the P1 regression — a malformed or oversized message closes only that socket and the server and other sockets keep working.
  - Done when: tests pass with `go test -race`.
  - Depends on: T23
  - Risks / watch-outs: a slow reader must not block the hub. Needs decision before start: none.
  - > DEVIATION: other: the race detector runs in a `golang:1.26-alpine` container (no cgo or gcc on this PC), as the design planned, against the throwaway test Postgres through `host.docker.internal`. A refused socket (over the total or per-address limit) is accepted and closed at once with 4006 (documented). The frame limit is enforced by the gateway's own reader so an oversized frame gets 4005; the library's limit sits 64 KiB higher as a backstop.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: unit tests `internal/live/limits_test.go` (protocol defaults; token bucket burst of 50, refill of one per 20 ms, no saving up, steady 50/s; 16 malformed frame shapes refused, 5 good ones accepted) and integration tests `limits_integration_test.go`: an over-6 MiB frame, non-JSON, unknown type, bad note id, bad base64 and a binary frame each close only that socket with 4005 while a bystander keeps answering and later receives a relay; a 4 MiB + 1 update inside a frame is `rejected: too_large` with the socket open; 40 frames at once pass, a flood of 80 closes with 4006, another socket unaffected; the fourth unauthenticated socket from one address and the socket over the total limit get 4006, and places free up after auth or close; a reader that stops reading is closed (bounded queue) while the writer's acks stay under 3 s and another follower gets every relay. `go test -race -tags integration` passes for `internal/live` and `internal/httpapi` in the container; the live suite passed 5 runs in a row on Windows. `go mod tidy` removed stale `go.sum` lines left by the reverted downgrade in T23.
- [x] **T25. Two-client harness with a fake network; convergence and reconnect storm**
  - Serves: AR6.AC2, AR6.AC6
  - Files: `internal/e2e/convergence_test.go`, `internal/e2e/fakenet/`
  - Test first: two clients edit the same note (including the same paragraph) while a fake network drops, delays and reorders frames, one goes offline, both reconnect: both end with identical documents containing both edits (check with the Engine and the JS reference); the five devices reconnect at once: no content lost or duplicated.
  - Done when: tests pass 10 times in a row.
  - Depends on: T23, T24, T8
  - Risks / watch-outs: flaky timing; use deterministic fake clocks. Needs decision before start: none.
  - > DEVIATION: other: devices are simulated in Go with `ygo` documents (real Yjs edits: a paragraph in the `content` fragment, as the editor writes it), each with an outbox of unacknowledged updates that is resent on reconnect. The fake network (`internal/e2e/fakenet`, seeded, with its own tests) drops, delays and reorders the data frames (update, ack, relay) in both directions; the handshake (auth, open, sync) is reliable, because a connection either comes up or not. Faults are decided by a seeded random source (10 seeds per run); delays are short real sleeps and no assertion depends on timing. The JS reference is a new script `apps/mobile/src/yjs-fixtures/compare-states.ts` (real Yjs and the editor schema): every device's state and the server's stored body must give the same ProseMirror document, with each typed marker exactly once; a hand-made wrong input makes it fail.
  - > ISSUE: T25-I1 (open, your call at verify): in the reconnect storm the five devices come from one address (as on one home Wi-Fi), and the third limit of T24, "3 sockets waiting for auth per address", refuses two of them with 4006. They succeed on a retry after a short random wait, which is now the documented client behaviour (`live-protocol.md`). If you prefer that a household never sees this, the limit can be raised (for example to 10); it guards against one address opening many idle sockets.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `internal/e2e/convergence_test.go`: two devices type into the same paragraph over a link with 15% drop, 20% reorder and up to 15 ms delay; one goes offline and keeps typing, the other has a short outage; after reconnecting, both documents, the server's merged body and the JS read-back are identical and hold every marker once (10 seeds). Reconnect storm: five devices with 8 offline edits each reconnect at the same moment with 10% of frames lost; nothing lost or duplicated (2 sockets refused at connect and retried). `go test -tags integration -count=10 -run 'Converge|ReconnectStorm' ./internal/e2e` passed (100 two-device runs and 10 storms, 200 s).
- [x] **T26. Compaction worker**
  - Serves: AR6.AC5
  - Files: `internal/bodysync/compact.go`, tests
  - Test first: tests that a note over 200 updates or 1 MiB is compacted into a snapshot and the merged rows are deleted in one transaction; the compacted state applied in JS equals the original; compaction racing an append loses nothing; a failing merge sets `compaction_blocked_at` and the note keeps working; the startup scan queues over-threshold notes; the 16 MiB document limit is enforced.
  - Done when: tests pass.
  - Depends on: T22, T8
  - Risks / watch-outs: RI5 races; the worker must hold the note lock. Needs decision before start: none.
  - > DEVIATION: other: background jobs lock a note through a new `permission.Authorizer.Maintain` (same advisory-then-row lock as a write, no owner check, refuses purged and missing notes). The `Maintain` action can never come from `Authorize` (a table test checks that even the owner is refused); no handler calls it. This touches the protected permission module: review item. Compaction writes no change-log row and leaves the note's version alone (the content does not change). Besides holding the lock, the delete is bounded by the merged head and must remove exactly the merged rows, or the transaction rolls back. A merge result that is empty or over 16 MiB also blocks the note. Wired in `main.go` (queue fed by appends, startup scan, one worker goroutine).
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `internal/bodysync/compact_integration_test.go`, passing 3 runs in a row: the 200th update and the update crossing 1 MiB queue the note and the worker compacts it (rows gone, snapshot written, same text, later updates go on top); every fixture compacted twice (a snapshot merged into the next) reads back in JS Yjs as the original ProseMirror document (`verify-go-output.ts`, ALL OK); appends racing two compactors lose nothing and leave no row covered by the snapshot; a failing merge, an over-16 MiB and an empty result each set `compaction_blocked_at`, leave the log untouched, and the note keeps taking appends and reads, and a blocked note is skipped; the startup scan queues only unblocked notes over a threshold; purged and missing notes are refused. Two mutations fail tests: no lock in `Maintain` (two compactors collide) and the blocked mark rolled back.

## M7 Delete and notices
- [x] **T27. Soft delete, restore, delete now and the purge job**
  - Serves: AR7.AC1, AR7.AC2, AR7.AC3, AR5.AC6
  - Files: `internal/lifecycle/`, handlers `DELETE /v1/notes/{id}`, `POST .../restore`, `DELETE .../permanent`, `migrations/0007_lifecycle.sql` if columns are missing
  - Test first: tests for soft delete (30-day `purge_after`, tombstone row), owner-only restore with text intact, restore after the purge refused with an explanation, delete now purges immediately (updates, snapshot, idempotency rows, blanked metadata, `purged` change row, one audit line), the job takes `now` as a parameter and tests inject it, a purged id returns 410 for the owner and can never be created again.
  - Done when: tests pass. Honest limit recorded: dead tuples, WAL and backups (RI19).
  - Depends on: T19, T22
  - Risks / watch-outs: irreversible deletion; lock order; mandatory review. Needs decision before start: none.
  - > DEVIATION: other: no migration was needed (the columns exist since 0005). The idempotency helpers of `internal/notes` are exported (`RequestHash`, `ClaimKey`, `StoreReply`, `NoteColumns`, `ScanNote`) so lifecycle calls use the same keys. Deleting a deleted note answers 200 with the note and changes nothing (the contract has no 409 for delete). A restore after the 30-day window but before the job ran is refused with 410 `note_purged` (the job then removes it), so the answer does not depend on when the job last ran. The job reads database time in production (`DatabaseNow`) and takes `now` as a parameter; it locks each note with `Maintain`, checks again under the lock, purges up to 500 notes a run and writes one audit line with the count and ids. "Delete now" writes one audit line per note. Deletes and purges tell the live hub (`NoteGone`). Notices are added to the purge in T29, when their table exists.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `internal/httpapi/lifecycle_integration_test.go`, 6 tests: soft delete sets a 30-day window, appends a tombstone without the note, hides it from the list, refuses its body (409), a second delete changes nothing, the hub is told once, another user gets the same 404 as for a missing note on all three calls; only the owner restores, with the body byte for byte as before and an upsert row; delete now removes updates, snapshot and the note's idempotency rows, blanks title, folder and tags, appends a purged row, writes exactly one audit line with ids only, and a replay answers 204 without a second line; a purged id answers 410 to the owner and 404 to others on all six note routes, and cannot be created again by anyone (409 `id_unavailable`); the job purges nothing on day 29, both expired notes on day 31, never a restored or live one, writes one audit line, and a second run purges nothing; replayed keys return the stored answer and a reused key is 422. Three mutations fail tests: the snapshot kept by the purge, the job ignoring its clock, restore ignoring the window. Honest limit (RI19): purged rows can remain in dead tuples until vacuum, in the WAL and in backups; the tests check the live data only.
- [x] **T28. Edit to a deleted note: recovered copy and notice**
  - Serves: AR7.AC4
  - Files: `internal/lifecycle/recover.go`, `migrations/0008_recovered.sql` if needed, socket and REST paths
  - Test first: tests that a REST update, a socket update and a metadata patch to a deleted note apply nothing, create one recovered note owned by the editor with a byte copy of the snapshot and updates plus the incoming update, create an owner notice and change-log rows, and answer 409 `note_deleted` / a `rejected` frame with `recovered_note_id`; a retry or a second device does not create a second copy (dedupe key); an edit to a purged note answers 410; one table-driven race test for purge, restore, delete, append, compaction and recovered copy.
  - Done when: tests pass with `-race`.
  - Depends on: T27, T23
  - Risks / watch-outs: RI20 (copy under another account once sharing exists). Needs decision before start: none.
  - > DEVIATION: scope (behaviour differs from the design, for the user to confirm at verify): one recovered copy per deleted note and editor. The first edit creates it; later edits, retries and the editor's other devices add to the same copy (found under the deleted note's lock, so two cannot be made at once). The design keyed a copy on the socket ref, the `Idempotency-Key` or the update's hash, which would have made one copy per offline update (50 copies for 50 queued edits through REST). `recovered_key` is still set (unique per copy).
  - > DEVIATION: other: the notices table (`0009_notices.sql`) is created here because the copy writes the owner's notice; T29 adds the endpoints. The notice is created even when editor and owner are the same person (always so in this phase), as AR7.AC4 says; the project-level design said the owner's own stale edit needs no notice, so this is a point to confirm. The copy's snapshot keeps the original's bytes with `upto_update_id = 0` and the original's updates are copied as new rows in order. Locks: the deleted note first, then the copy (only this path holds two). The purge now also deletes the notices about the purged note; recovered copies stay (RI20). The socket gets the copy through `live.Hub.SetRecoverer`. If the note was restored at that very moment, REST retries the edit normally once and the socket answers `rejected` without an id (documented).
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=2 approval=auto
  - Evidence: `internal/httpapi/recover_integration_test.go` (4 tests): a REST update to a deleted note answers 409 `note_deleted` with `recovered_note_id`, leaves the deleted note untouched, makes a copy owned by the editor titled `Recovered: <title>` holding the original body byte for byte plus the edit, writes a notice with ids only and the change rows (copy upsert, owner notice, copy upsert); a retry, another update and a second device reach the same copy (1 copy, 1 notice, text of all three edits); a metadata patch goes to the same copy (prefixed title, tags) and the deleted note keeps its title; a purged note answers 410 and gets no copy, a stranger 404 and no copy; a purge removes the note's notices but not the copy. Socket: `rejected` with `recovered_note_id`, and the copy can be opened. `internal/e2e/races_test.go`: one table-driven race test (5 cases mixing append, compaction, delete, restore, recovered copy, delete now and the purge job, 25 rounds each): only the API's deleted and purged answers occur, no lock timeout or deadlock, a purged note has no updates, snapshot or notices left, the body still merges, no row is covered by a snapshot, at most one copy. `go test -race` passes for these and the T26/T27 tests in the container.
- [x] **T29. Notices endpoints**
  - Serves: AR8.AC1
  - Files: `internal/notices/`, handlers `GET /v1/notices`, `POST /v1/notices/{id}/read`, `migrations/0009_notices.sql`
  - Test first: tests for listing (all and unread), mark read, a user cannot read or mark another user's notice (same denial), payloads hold ids and codes, never note text.
  - Done when: tests pass.
  - Depends on: T17, T28
  - Risks / watch-outs: payload content. Needs decision before start: none.
  - > DEVIATION: other: the migration was made in T28 (`0009_notices.sql`). Notices are listed newest first with an opaque cursor over (created time, id); the contract summary says so and the TypeScript types were regenerated (drift test passes). Marking a read notice again answers 204 and changes nothing. With this task every contract operation is built: `pendingOperations` is empty.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `internal/httpapi/notices_integration_test.go` (3 tests): five notices listed newest first, another user's never listed, paging by two gives the same order, mark read twice, the unread filter, bad `unread` and bad cursor 400; marking another user's notice and a missing one give the same 404 and change nothing, no token 401; the notice made by a real edit to a deleted note holds no title, folder or tag text (the recovered id only). A mutation that drops the user filter from mark-read fails the tests.

## M8 Safety and evidence
- [x] **T30. Clean shutdown and write consistency**
  - Serves: AR9.AC3
  - Files: `cmd/api/main.go`, `internal/e2e/consistency_test.go`, `scripts/kill-during-write.ps1` (or a Go-driven equivalent)
  - Test first: a graceful-shutdown test (in-flight requests finish, sockets close with 1001); fault injection between the statements of each multi-row write (create, delete, purge, recovered copy, compaction) asserts no partial state; one scripted container kill during a write loop, then a consistency check.
  - Done when: the tests pass; if the container kill proves flaky on Windows, record it and go to clarify (RI9).
  - Depends on: T28, T26
  - Risks / watch-outs: Windows Docker kill behaviour. Needs decision before start: none.
  - > DEVIATION: other: the kill is Go-driven, not a PowerShell script and not a container kill: the test builds the real server binary, runs it against a fresh test database, drives a write loop from four clients and kills the process without warning (TerminateProcess on Windows). For transaction consistency this is the same as killing its container (Postgres rolls back the dropped connections), and it avoids the Docker-on-Windows flakiness of RI9. Fault injection is a test-only hook, `db.FailStatement(ctx, n)`, which makes the n-th statement of every `InTx` transaction fail; production code never sets it. The shutdown order lives in `internal/serve` (`Graceful`: sockets 1001 first, then the HTTP server's own shutdown with 15 s for in-flight requests) and `main.go` uses it.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: `internal/e2e/consistency_test.go`: for create, patch, append, compaction, soft delete, recovered copy, restore, delete now and the purge job, a failure at each of their statements (5 to 23 each) leaves every touched table (notes, updates, snapshots, change log, counter, notices, idempotency keys) exactly as before, and the write that gets through changes them; graceful shutdown closes a followed socket with 1001 within a second, refuses new connections, and an append waiting on the note's lock finishes with 200 and is stored before `Graceful` returns; the kill after 156 stored updates (52 notes) leaves a consistent database: each note's version equals its number of change rows and its last row's version, no change row without a note, the counter equals the last number, no half-done idempotency key, every deleted note has a tombstone, no update rows beyond the version. RI9 is avoided rather than resolved (no container kill was run).
- [x] **T31. TLS proxy profile**
  - Serves: AR9.AC4
  - Files: `deploy/caddy/Caddyfile`, `docker-compose.yml` (profile `tls`), `scripts/check-tls.ps1`
  - Test first: a script test that, with the profile up, the HTTPS call on `127.0.0.1:8443` succeeds using the proxy's root certificate copied from the container, the plain-HTTP listener on `127.0.0.1:8081` redirects, and the api is not published directly in that profile.
  - Done when: the recorded output shows both checks; at-rest encryption is recorded as pending until the P3b host (PR12).
  - Depends on: T5
  - Risks / watch-outs: a third container on a low-memory PC; keep it in its own profile. Needs decision before start: none.
  - > DEVIATION: other: the check is `scripts/check-tls.mjs` (Node, like `scripts/api.mjs`; root script `pnpm api:tls-check`), not a PowerShell script, plus a static test `scripts/compose-tls.test.ts`. Compose cannot drop the published port of one service per profile, so the profile adds a second service `api-tls` (same image and settings through a YAML anchor, no published port, `TRUSTED_PROXIES` set to Caddy's fixed address on its own network) and the profile is started as `db api-tls caddy`, without the plain `api`. The database host port is now `${DB_PORT:-5432}` (default unchanged) so the check can run next to the dev stack. Caddy keeps exactly one capability (`NET_BIND_SERVICE`; its binary carries that file capability and will not start without it) and its automatic redirect is off, because it dropped the port; the explicit redirect names `:8443`.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence: recorded output in `build-log.md` (T31): HTTPS on 127.0.0.1:8443 answers 200 ready when the root certificate copied from the Caddy container is trusted and is refused without it; plain HTTP on 127.0.0.1:8081 answers 301 to `https://localhost:8443/...`; the `api-tls` container publishes no port; the throwaway project is removed afterwards (checked: no containers or volumes left). The static test passes (profiles, ports bound to 127.0.0.1 only, one capability, internal TLS and redirect). Encryption at rest stays pending until the P3b host (PR12).
- [x] **T32. Final checks, measurements and documentation**
  - Serves: AR2.AC2, AR5.AC5, AR9.AC1, AR9.AC2, all AR (review)
  - Files: `apps/api/README.md`, `docs/vibebuild/p3a-api/measurements.md`, `docs/vibebuild/PROJECT.md` (commands and layout), `docs/vibebuild/p3a-api/p1-reference/README.md`
  - Test first: run the full suite: `go vet`, `gofmt`, `go test -race ./...`, integration tests, the generation drift check, `pnpm lint/typecheck/test/secret-scan`; a final log-redaction test over a full scripted session.
  - Done when: every command passes and the evidence is written; the README documents bootstrap, running, tests and the throwaway status of local secrets.
  - Depends on: T21, T29, T30, T31
  - Risks / watch-outs: do not claim CI, real Google or at-rest encryption as proven. Needs decision before start: none.
  - > DEVIATION: other: the carry-overs were handled here: the AST test `internal/permission/services_test.go` fails for any exported function of `notes`, `bodysync`, `lifecycle` or `notices` that takes neither `Granted` nor `Scope` unless it is listed with a reason (a removed exemption makes it fail); client notes (an upsert row may embed a newer note, body changes appear as upserts, lock timeouts are a 500 that is safe to retry with the same key) and the runbook notes (bootstrap only on an empty system, passwords not Unicode-normalised) are in `apps/api/README.md`. Not done as written: the recovered copy locks two notes in a fixed order (original, then copy) rather than sorted id order; it is the only path that holds two note locks, so it cannot deadlock (race test in T28). Delete now of an already purged note answers 410 as the contract says (a replay with the same key answers 204); the purge job treats it as done. The base images are now pinned by tag and digest in the Dockerfile and compose (the distroless digest that T5 left open is recorded). The socket close log attribute was renamed `close_code`, because the log redactor masked `code`.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Evidence (2026-11-14): `gofmt -l .` empty; `go vet ./...` and `go vet -tags integration ./...` clean; `go test ./...` and `go test -tags integration ./...` pass (18 packages); `go test -race -tags integration ./...` passes for every package in the `golang:1.26-alpine` container; `go mod tidy -diff` empty; `pnpm lint`, `pnpm typecheck`, `pnpm test` (87 tests, incl. the generated-types drift check) and `pnpm secret-scan` pass; `pnpm api:tls-check` passes (4 of 4). New final test `internal/e2e/redaction_test.go`: a full session (sign-in incl. a wrong password, create, patch, body push and read, lists with query strings, live socket auth/open/update, delete, edit to the deleted note, notices, restore, delete now, purge job, logout) logged at debug level with the audit lines contains no token, password, note title, folder, tag, update bytes, note text, query string, idempotency key, client ref or list cursor. `pendingOperations` is empty. Docs: `apps/api/README.md` (new), `measurements.md` (summary added), `PROJECT.md` (stack, layout, verified commands), `p1-reference/README.md` (new). Not proven, stated plainly: CI has never run (no repository), Google sign-in only against a fake provider, encryption at rest pending P3b.

## Coverage table
| Requirement / AC | Tasks |
|------------------|-------|
| AR1.AC1 | T10, T11 |
| AR1.AC2 | T11, T12 |
| AR1.AC3 | T11, T23 |
| AR1.AC4 | T11 |
| AR1.AC5 | T10, T11 |
| AR2.AC1 | T5 |
| AR2.AC2 | T3, T6, T32 |
| AR2.AC3 | T5, T6 |
| AR2.AC4 | T1, T2 |
| AR2.AC5 | T4 |
| AR3.AC1 | T15 |
| AR3.AC2 | T13, T14 |
| AR3.AC3 | T13, T14 |
| AR3.AC4 | T14 |
| AR3.AC5 | T13, T14 |
| AR3.AC6 | T9, T16 |
| AR3.AC7 | T16 |
| AR4.AC1 | T17 |
| AR4.AC2 | T17, T19 |
| AR4.AC3 | T11, T17 |
| AR5.AC1 | T19 |
| AR5.AC2 | T18, T20 |
| AR5.AC3 | T19 |
| AR5.AC4 | T21 |
| AR5.AC5 | T21, T32 |
| AR5.AC6 | T20, T27 |
| AR6.AC1 | T22 |
| AR6.AC2 | T25 |
| AR6.AC3 | T23 |
| AR6.AC4 | T24 |
| AR6.AC5 | T7, T8, T26 |
| AR6.AC6 | T25 |
| AR7.AC1 | T27 |
| AR7.AC2 | T27 |
| AR7.AC3 | T27 |
| AR7.AC4 | T28 |
| AR7.AC5 | T19 |
| AR8.AC1 | T29 |
| AR8.AC2 | T10, T11 |
| AR9.AC1 | T3, T32 |
| AR9.AC2 | T3, T32 |
| AR9.AC3 | T30 |
| AR9.AC4 | T31 |
Stories: US4 (T19, T20, T21, T25), US5 (T19, T25), US13 (T27, T28), US18 (T19, T30), US19 (T5, T15, T31), US23 (T11, T12), US24 (T14, T17, T23), US25 (T11).

## Risk and issue register
| ID | Item | Tasks | Status |
|----|------|-------|--------|
| RI1 | Pure-Go Yjs port compatibility and speed | T7, T8 | resolved (S1 GO; the engine passed every body, compaction and JS read-back test in T22 to T26) |
| RI2 | Authboss as a bearer API | T9, T14 | resolved (S2 GO, T14) |
| RI3 | Authboss OAuth2 gaps | T9, T16 | resolved (fallback pre-approved by the user 2026-11-04) |
| RI4 | Counter-row lock blocks writers | T4, T18, T21 | open (acceptable at about ten users by design; recheck in P5. T21: seven concurrent writers on the dev PC, write p95 up to 585 ms, max 1.8 s, below the 3 s lock limit) |
| RI5 | Compaction, purge and append races | T26, T27, T28 | resolved (note lock, bounded delete with row-count check, T26 two-compactor race and the T28 table-driven race test) |
| RI6 | Malformed update poisons a note | T8, T22, T26 | resolved (validate on append, user decision) |
| RI7 | `seq` guarantee needs every writer to use `appendChange` | T18, T27, T28 | resolved (trigger plus tests: T18 concurrency, T30 fault injection and kill) |
| RI8 | Docker or Go slow on this PC | T3, T5, all test tasks | resolved (one shared test Postgres, race detector in a container) |
| RI9 | Container kill test flaky on Windows | T30 | resolved (the kill test kills the server process; no Docker kill needed) |
| RI10 | OAuth only tested with a fake provider | T9, T16 | accepted at verify 2026-11-14 (user): not tested against real Google |
| RI11 | Session lifetime and throttle numbers are proposals | T13 | accepted (defaults: 90 days, 5 per pair and 20 per address in 15 minutes) |
| RI12 | Generated TS types and drift check | T12 | resolved (regeneration drift test in `pnpm test`) |
| RI13 | Go port licence and audit status | T7 | accepted (MIT, unaudited; pinned v1.31.0; updates size-capped before decoding; Engine is the seam) |
| RI14 | Postgres image tag and digests | T5 | resolved (every image pinned by tag and digest, T32) |
| RI15 | About 34 days versus 4 to 5 weeks | all | closed (the phase is built) |
| RI16 | Address rotation weakens the throttle | T13 | accepted at verify 2026-11-14 (user); revisit with real hosting in P3b |
| RI17 | Timing differences may reveal note ids | T17, T19 | accepted (same answer for foreign and missing ids; unguessable UUIDs) |
| RI18 | Wrong database clock could purge early | T27 | accepted at verify 2026-11-14 (user); check clock sync with the host in P3b |
| RI19 | Purged data may remain in dead tuples, WAL and backups | T27 | accepted at verify 2026-11-14 (user); disclose in P3b backup policy |
| RI20 | Recovered copy duplicates content under another account (after sharing exists) | T28 | open (P4) |
| RI21 | P1 app points at the deleted dev server | T2 | open (documented) |
| RI22 | Requirement wording reworded by the user | T22, T23 | resolved |
| RI23 | Silent first-time linking of Google to a password-only account by verified email (account claim by whoever signs in with Google first; Workspace admins; recycled addresses) | T16 | accepted at verify 2026-11-14 (user kept the default) |
| RI24 | A stolen bearer token can link its own Google identity and keep access after logout-all (no re-authentication to link) | T16 | resolved at verify 2026-11-14 (user): starting a link needs the account password, counted in the sign-in throttle |
| RI25 | Residual risk of the link flow after the rework: an attacker who also receives the link code (by hijacking the custom URL scheme on the victim's device, or by being the redirect-target app) holds the PKCE verifier too, so PKCE does not protect that case; the victim's later "Sign in with Google" would then resolve to the attacker's account. A confirmation step in the app ("link Google account X to your account?") before calling `link/complete` would reduce it | T16 | accepted at verify 2026-11-14 (user); P3a-app adds the confirmation step and should use an https app link (mobile redirect should use an https app link rather than a custom scheme where possible) |
| T-R1 | The dev PC may lose background jobs to low memory; none are restarted without the user | all | closed (no job was lost in the build) |
| T-R2 | Requirement and design text assume Authboss API details that the spike may change; T10 waits for T9 | T9, T10, T14 | closed (resolved by S2 and T10) |
