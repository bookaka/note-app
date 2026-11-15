# Design: p3a-api (Go + Gin + PostgreSQL API, Docker first)
Inputs: 01-requirements.md v2, 02-options.md v1 (Decision: pure-Go Yjs port via spike; Authboss), 03-plan.md v2, project-plan `04-design.md` v5 (architecture; this design follows its components, data model, change-log and Yjs decisions), PROJECT.md (protected areas, conventions). Version 2 (after critique, see critique-design.md; user answers of 2026-11-04 on the Authboss fallback, validate-on-append and socket semantics are applied). Greenfield server: the only existing code read was the P1 throwaway server `apps/server/src/index.ts` (message shape: JSON `{type: "sv"|"update", data: base64}`, rooms per note, server answers an `sv` with the missing diff) and `packages/shared/src/bridge.ts` (limits: base64 payload at most 8 MiB characters; `parseServerMessage`). Library names are proposals unless the user decided them (Go, Gin, PostgreSQL, Docker, pure-Go Yjs port, Authboss are decided).

## Overview
One Go binary `api` (modular monolith) plus Postgres, started by `docker compose`. Every request passes: request id and redacting logger, panic recovery, size limit, CORS, minimum-version check, authentication (bearer token), then a handler that asks the **permission module** for a `Granted` value before it may touch a note. Metadata (title, folder, tags, version, deleted state) lives in `notes`; every committed change appends to one global `change_log`; the note body is an append-only `yjs_updates` log with a compacted `yjs_snapshots` row per note. The same service functions serve REST (background sync) and the live WebSocket.
```
 clients (Expo app now, web later)
      | HTTPS  Authorization: Bearer ...                 | WebSocket /v1/live (token in first message)
 +----v------------------------------------------------- v-------------------+
 | Gin router -> middleware chain -> handlers   |   live gateway (coder/websocket) |
 |            \                                  /                                |
 |   permission module (the only gate)  -> services: notes, changelog, bodysync,   |
 |   auth (Authboss + bearer sessions)             lifecycle (delete/restore/purge), notices |
 |   yjs.Engine (pure-Go port, behind an interface)                               |
 +-------------------------------- pgx pool ------------------------------------+
                                       |
                                  PostgreSQL (docker volume)
```

## Changes by file
New (nothing existing is changed except as marked). Module name `note/api`.
| Path | Purpose |
|------|---------|
| `apps/api/go.mod`, `go.sum` | module and pinned dependencies |
| `apps/api/cmd/api/main.go` | start: config, logger, pool, migrate (when `MIGRATE_ON_START=true`), router, purge job, graceful shutdown |
| `apps/api/cmd/api/admin.go` | subcommands `api admin bootstrap|reset-password` (password read from a terminal or stdin, never from args or env). A restart clears the in-memory sign-in throttle, so there is no unlock command |
| `apps/api/internal/config/` | env parsing and validation; startup fails with a clear message naming the missing variable (never printing values) |
| `apps/api/internal/logx/` | `slog` handler with a deny-list of attribute names and a request logger that logs method, route template, status, duration, user id and request id only (never query string, headers, bodies) |
| `apps/api/internal/db/` | pgx pool, transaction helper `InTx`, `migrations/*.sql` (embedded) with a committed manifest `migrations.sum` (SHA-256 per file) that a test and the startup check compare with the embedded files, `queries/*.sql` + sqlc-generated code, migration runner; `InTx` sets `lock_timeout` 3 s and `statement_timeout` 10 s for every write transaction |
| `apps/api/internal/httpapi/` | Gin engine, `route.go` (registration helper that requires a permission descriptor), middleware (`requestid`, `recover`, `limit`, `cors`, `version`, `authn`), error type and mapping, handlers per area |
| `apps/api/internal/auth/` | Authboss wiring (storer, bearer `ClientStateReadWriter`), sessions, Google link-only flow, in-memory throttle, one-time login codes |
| `apps/api/internal/audit/` | append-only JSON lines (`event=audit`) on stdout for bootstrap, password reset, logout-all, purge (count and ids), delete now; a replay script is P3b |
| `apps/api/internal/permission/` | the permission module (see Security) |
| `apps/api/internal/notes/` | note metadata service, idempotency, versions |
| `apps/api/internal/changelog/` | counter-based appender and the cursor reader |
| `apps/api/internal/bodysync/` | update log append/read, validation, relay hub, compaction |
| `apps/api/internal/live/` | WebSocket gateway: connection state machine, limits, fan-out |
| `apps/api/internal/yjs/` | `Engine` interface, the chosen pure-Go port adapter, test fixtures |
| `apps/api/internal/lifecycle/` | soft delete, restore, delete now, purge job, recovered copy |
| `apps/api/internal/notices/` | notice store |
| `apps/api/internal/testdb/` | per-test database helper (see Test strategy) |
| `apps/api/api/openapi.yaml`, `apps/api/api/live-protocol.md` | the contract: HTTP and socket (source of truth) |
| `apps/api/Dockerfile`, `docker-compose.yml`, `deploy/caddy/Caddyfile` | local run; compose profile `tls` adds the proxy |
| `apps/api/Makefile` | `fmt-check`, `vet`, `test`, `test-int`, `gen` (sqlc + TS types), `up`, `down` |
| `packages/shared/src/api.generated.ts` | TypeScript types generated from `openapi.yaml` with `openapi-typescript` (generated, ignored by lint and prettier like the editor bundle); `packages/shared/src/index.ts` re-exports it. The CRDT schema file is untouched |
| `.env.example` (modify) | names only, see Configuration |
| `.github/workflows/ci.yml` (modify) | add Go jobs next to the Node job; unproven (no repository) |
| `docs/vibebuild/p3a-api/p1-reference/` | archive of the P1 server and the written P1 message shape (created before deletion) |
| `apps/server/` | **deleted** after the archive exists (M0); `pnpm-workspace.yaml` still matches `apps/*` and needs no change; root scripts that name `@note/server` are removed |

## Interfaces and data
### Conventions
- Paths under `/v1`. JSON, snake_case. Times are RFC 3339 UTC. Ids are UUIDs (note ids are chosen by the client).
- Error body: `{"error":{"code":"…","message":"…","request_id":"…"}}`. Codes are listed in the OpenAPI document: `unauthenticated`, `forbidden_or_missing` (one code for "not yours" and "does not exist"), `note_deleted` (409), `note_purged` (410), `id_unavailable` (409), `idempotency_mismatch` (422), `validation_failed` (400), `rate_limited` (429, with `Retry-After`), `upgrade_required` (426, includes `min_version`), `payload_too_large` (413), `internal` (500, no detail), `current_password_wrong` (403, change password with a wrong current password; the session is still valid).
- Lists: `?limit=` (default 50, max 200) and `?after=` opaque cursor; answer `{items, next_after}`.
- Request headers: `Authorization: Bearer <token>`; `X-Client-Version` (semver) and `X-Client-Platform` on every `/v1` route except `/health`, `/version` and `/openapi.yaml`; `Idempotency-Key` (1 to 64 URL-safe characters) on note create, patch, delete, restore.

### HTTP endpoints (summary; the OpenAPI file has the full shapes)
| Area | Endpoint | Notes |
|------|----------|-------|
| meta | `GET /health`, `GET /version`, `GET /openapi.yaml` | no auth; health is ready only if the database answers |
| auth | `POST /v1/auth/login` `{identifier, password}` | identifier = email or username; returns `{token, expires_at, user}` |
| | `POST /v1/auth/logout`, `POST /v1/auth/logout-all` | end this / every session |
| | `GET /v1/me` | profile and linked methods |
| | `POST /v1/auth/google/start` `{redirect_uri, code_challenge}` | returns the Google authorization URL; server stores state, nonce and the app's PKCE challenge; redirect must be in `OAUTH_ALLOWED_REDIRECTS` |
| | `GET /v1/auth/google/callback` | provider redirect; on success redirects to `redirect_uri?code=<one-time login code>` |
| | `POST /v1/auth/exchange` `{code, code_verifier}` | one-time code (60 s, single use) plus the app's PKCE verifier to bearer token |
| | `POST /v1/auth/google/link/start`, `DELETE /v1/auth/google` | link (signed in) and unlink; last method cannot be unlinked |
| notes | `POST /v1/notes` `{id,title,folder,tags}` | create; existing id owned by someone else: 409 `id_unavailable` identical to any other conflict, nothing revealed |
| | `GET /v1/notes?after=` | the user's live notes (first full sync) |
| | `PATCH /v1/notes/{id}` `{base_version,title?,folder?,tags?}` | last write in server order wins; answer `{note, superseded}` |
| | `DELETE /v1/notes/{id}` (soft), `POST /v1/notes/{id}/restore`, `DELETE /v1/notes/{id}/permanent` (delete now) | owner only |
| sync | `GET /v1/changes?cursor=&limit=` | rows after the cursor in commit order: `{seq, kind: upsert|tombstone|purged|notice, note_id, version, note?}`, plus `next_cursor`, `has_more` |
| body | `GET /v1/notes/{id}/doc` | `{snapshot?, updates[], head}` base64, for background sync |
| | `POST /v1/notes/{id}/updates` `{update}` | append one Yjs update (same service as the socket) |
| notices | `GET /v1/notices?unread=`, `POST /v1/notices/{id}/read` | |

### Database schema (migrations are versioned SQL, goose, embedded; applied files are never edited; the committed manifest `migrations.sum` holds the SHA-256 of every migration file, and a test plus the startup check fail on a mismatch or an edited file)
- `users(id uuid pk, email citext unique not null, username citext unique null check (username !~ '@'), password_hash text null, disabled_at, created_at)`. The `@` check keeps "email or username" lookups unambiguous. `password_hash` null is allowed only while a Google identity is linked.
- `oauth_identities(id, user_id fk, provider text, subject text, email_at_link citext, created_at, unique(provider, subject))`.
- `sessions(id uuid pk, user_id fk, token_hash bytea unique, created_at, expires_at, revoked_at, client_label)`; absolute expiry only (90 days), no idle timer, no `last_used_at` writes.
- `oauth_flows(state_hash bytea pk, kind text, pkce_challenge text, nonce_hash bytea, redirect_uri text, user_id fk null, login_code_hash bytea null, expires_at, used_at)`: one short-lived row per Google flow (state, then the one-time login code); deleted on use or expiry.
- `notes(id uuid pk, owner_id fk, title text, folder text, tags text[], version bigint, deleted_at, purge_after, purged_at, recovered_from uuid null, recovered_key text null, compaction_blocked_at timestamptz null, created_at, updated_at)`. Checks: lengths (title 500, folder 200, `cardinality(tags) <= 50`; per-tag length is validated in the service), `(deleted_at is null) = (purge_after is null)`, `purged_at` implies `deleted_at`. Unique index `(recovered_from, owner_id, recovered_key)` where `recovered_from is not null` (dedupes recovered copies). **A purged note keeps its row with title, folder and tags blanked and `purged_at` set**, so "purged" (410) is told apart from "never existed" for the owner, and a purged id can never be created again.
- `yjs_updates(id bigserial pk, note_id fk, data bytea, created_at, client_ref text)` index `(note_id, id)`; `yjs_snapshots(note_id pk fk, data bytea, upto_update_id bigint, bytes int, updated_at)`.
- `change_log(seq bigint pk, audience_user_id fk, note_id uuid, kind text, note_version bigint, created_at)` index `(audience_user_id, seq)`. Rows carry ids and versions only, never content. In this phase the audience is the owner; P4 adds a row per recipient. Rows are never deleted (no retention floor is needed at this size; if pruning is ever added it must come with a "cursor too old, do a full resync" answer, noted for later phases).
- `change_counter(id smallint pk check (id=1), value bigint)` (one row) and a trigger on `change_log` that rejects an insert whose `seq` differs from the counter's current value.
- `idempotency_keys(user_id, key, note_id uuid null, request_hash bytea, status int, response jsonb, created_at, pk(user_id,key))`; deleted after 7 days and, on purge, for that note.
- `notices(id uuid pk, user_id fk, kind text, note_id uuid null, payload jsonb, created_at, read_at)`; payload holds ids and a short code, never note text.
- Throttle counters are in memory (one instance); there is no table for them.

### Change log (commit-order-safe cursor, RI7)
Every path that changes a note ends with `appendChange`, the only function that writes `change_log` (the REST services, the socket path, the purge job, the recovered-copy transaction and the CLI all call it; it may be called more than once in a transaction, for example for two audiences): `UPDATE change_counter SET value = value + 1 RETURNING value`, then `INSERT INTO change_log`. The row lock on `change_counter` is held until commit, so writers are serialized and **`seq` values become visible in the order they are numbered**. This relies on READ COMMITTED or stronger and on every writer going through `appendChange`; the trigger makes the second part mechanical (a direct insert with a wrong `seq` fails). A reader that has seen seq N has seen every smaller seq, because each poll is a new statement. A rolled-back transaction burns no number. Rules: the append is the last statement of each transaction; `lock_timeout` and `statement_timeout` come from `InTx`; no network call inside a transaction. Concurrency tests: many goroutines write with random delays between the append and the commit, some roll back, some use the purge and recovered-copy paths, and a reader polls throughout; the test asserts the reader's sequence is strictly increasing with no later-arriving lower number and that a forged insert is rejected.

### Body sync
- **Update log:** the server stores update bytes unchanged, in order. Each incoming update is first checked with `Engine.Validate` (a structural decode, no transformation); the bytes forwarded to other sockets are the original bytes. (User decision 2026-11-04: validate on append; AR6.AC1 is reworded to "the relay never changes or interprets content; a decode check rejects malformed updates". S1 measures the cost.)
- **Engine interface** (in `internal/yjs`, implemented by the port chosen in S1):
  - `Validate(update []byte) error`
  - `Merge(updates [][]byte) ([]byte, error)` (compaction)
  - `Diff(state []byte, stateVector []byte) ([]byte, error)` (what a client lacks)
  - `StateVector(update []byte) ([]byte, error)`
  - `PlainText(state []byte, fragment string) (string, error)` (fragment `content`)
  If `Diff` cannot be provided the server sends the snapshot plus every later update; Yjs ignores what the client already has.
- **Per-note lock:** every change to a note's state takes `pg_advisory_xact_lock(hash(note_id))` first, then loads the note row `FOR UPDATE` for write actions (`FOR SHARE` only for reads). The order is always advisory lock, then row lock, so two writers cannot deadlock by upgrading a share lock. This covers append, compaction, soft delete, restore, delete now, purge and recovered-copy creation.
- **Reads are consistent:** `GET /doc` and the socket `sync` read the snapshot and the later updates in one `REPEATABLE READ` transaction.
- **Compaction:** after an append that makes the note exceed 200 updates or 1 MiB of update bytes since the snapshot, a worker (one goroutine) takes the note lock, merges snapshot plus updates up to a chosen id, writes the new snapshot and deletes exactly those rows in one transaction. On startup the worker queues every note over the threshold (the queue itself is in memory). If `Merge` fails, the note gets `compaction_blocked_at` and is skipped (with a logged warning) until an operator clears it; reads and appends still work. Limits: one update 4 MiB decoded, a note's document at most 16 MiB after compaction; over the limit an append is refused with `payload_too_large` (REST 413; socket `rejected` frame with reason `too_large`, the socket stays open).
- **Edit to a deleted note** (REST update, socket update, metadata patch): nothing is applied to it. In one transaction the server creates a new note owned by the editor (server-generated id, title `Recovered: <title>`, `recovered_from` = the deleted note, `recovered_key` = the socket `ref`, the `Idempotency-Key`, or the SHA-256 of the update, so a retry or a second device does not make a second copy), copies the deleted note's snapshot and update rows byte for byte, appends the incoming update, writes change-log rows and creates a notice for the owner. Answer: 409 `note_deleted` with `recovered_note_id` (socket: `rejected` frame). Edits to a purged id return 410 `note_purged`; the client keeps its copy. Creating a note with an id that is purged answers 409 `id_unavailable`. Known later issue: the recovered copy duplicates the deleted note's content under the editor's account; once sharing exists (P4), "delete now" on the original does not remove copies owned by others; flagged for P4.

### Live socket (`/v1/live`, protocol file `live-protocol.md`)
Text frames of JSON `{ "t": …}`; payload bytes are base64 (same as P1). The URL carries nothing secret.
1. Client connects, then must send `{"t":"auth","token":"…","client_version":"…"}` within 5 s, else close 4001. Before auth a socket may send nothing else (any other frame closes 4005). At most 3 unauthenticated sockets per address.
2. `{"t":"open","note":"<uuid>","sv":"<b64 state vector, optional>"}` follows a note. The permission module is asked; a denial replies `{"t":"denied","note":…}` (same for missing notes). On success the server replies `{"t":"sync","note":…,"data":"<b64 diff or snapshot+updates>","head":N}`.
3. `{"t":"update","note":…,"data":"<b64>","ref":"…"}` appends. Permission and the deleted/purged state are checked on every frame, and the session is re-validated on every frame (a 1 s cache). Success replies `{"t":"ack","ref":…}`; **the relay to the user's other sockets happens after the transaction commits**, with the original bytes. A deleted note replies `{"t":"rejected","note":…,"reason":"deleted","recovered_note_id":…}`. When a note is deleted or lost, the server sends `{"t":"denied","note":…}` to followers and unfollows it; further updates for it are refused. The socket stays open (user decision 2026-11-04; AR6.AC3 is reworded accordingly).
4. `{"t":"close_note","note":…}`; `{"t":"ping"}` / `{"t":"pong"}`.
5. Limits: frame 6 MiB (a larger bridge payload from P1 is refused), 50 frames per second per socket (token bucket), 100 sockets in total, a bounded send queue per socket (256 frames or 8 MiB): a slow socket that overflows is closed. Close codes: 4001 auth timeout or invalid token, 4002 session ended, 4005 invalid or oversized frame, 4006 rate limited or send queue overflow, 4426 upgrade required. A violation closes only that socket.
6. **Session end:** logout, logout-all and password reset tell the hub, which closes that user's sockets with 4002 immediately (same process); expiry is caught by the per-frame validation. There is no periodic sweep.
7. One server instance, so the hub is in memory; a restart closes every socket (1001) and clients reconnect and re-sync from their state vectors.

## Behavior and error handling
- **Create/patch/delete idempotency:** the key plus a hash of the request (canonical JSON of the body, the method and the path; headers are excluded) is stored with the response in the same transaction as the change. Two concurrent requests with one key: the second waits on the primary-key insert and then replays the stored response. The same key with a different request is 422. The purge deletes that note's idempotency rows, and keys are dropped after 7 days.
- **Metadata LWW:** `PATCH` locks the note `FOR UPDATE`, applies the supplied fields, increments `version` and appends a change; `superseded` is true when `base_version` differed from the version before the write. No 409 is used for stale writes.
- **Delete:** sets `deleted_at` and `purge_after = deleted_at + 30 days` (database time), appends a `tombstone` change; restore clears both and appends an `upsert`.
- **Purge routine** (one function, called by the job and by delete now): under the note lock it deletes the update rows, the snapshot and the note's idempotency rows, blanks title, folder and tags on the note row, sets `purged_at`, and appends a `purged` change row. It writes one audit line. The job runs every `PURGE_INTERVAL` (default 1 h) and takes `now` as a parameter (production passes database time; tests pass a fixed clock). There are no extra brakes beyond the 30-day window; a wrong clock is a deployment problem (P3b hosting), recorded as RI18. Honest limit: rows removed from Postgres can remain in dead tuples until vacuum, in the write-ahead log and in any backup or volume copy; purge removes them from the live data, not from every physical copy. The test checks the live data.
- **Sessions:** token = 32 random bytes from `crypto/rand`, base64url, prefix `ns_`; only `SHA-256(token)` is stored. Lookup is by hash. Absolute lifetime 90 days. `logout-all` and `reset-password` revoke every session and tell the hub.
- **Sign-in throttle (in memory):** failures are counted per `(normalized identifier, address)` pair and per address. 5 failures for a pair lock it for 15 minutes; 20 failures from one address in 15 minutes lock that address. A lock answers 429 with `Retry-After` for any identifier, existing or not, so nothing leaks. An attacker locks only their own pair, never the owner's. Trade-off, accepted for a private server of about 10 users and listed as RI16: an attacker who rotates addresses is slowed only by the bcrypt cost and the per-address limit. Behind the proxy the real address is used because `TRUSTED_PROXIES` configures Gin's trusted proxies (default none). Sign-in compares against a dummy bcrypt hash when the identifier is unknown, so timing does not reveal accounts.
- **Google flow:** `google/start` takes the app's PKCE `code_challenge` and a `redirect_uri` from the allow-list, stores state, nonce and the challenge, and returns the authorization URL. The callback checks state, nonce, issuer, audience and `email_verified = true`, then finds a linked identity or an account with that verified email; otherwise it refuses and creates nothing. Success redirects to `redirect_uri?code=<one-time code>`; `auth/exchange` needs the code **and** the app's `code_verifier`, so an intercepted code is useless to another app. Provider tokens are discarded.
- **Minimum version:** middleware compares `X-Client-Version` with `MIN_APP_VERSION`; older or missing (when a minimum is set) answers 426 `upgrade_required`.
- **Startup:** missing required settings stop the process with a message naming the variable. Graceful shutdown: stop accepting, close sockets with 1001, finish in-flight requests within 15 s, close the pool.
- **Logging and audit:** structured, never note content, tokens, passwords, OAuth codes or query strings; a test sends sample requests (including a panic) and scans the captured output and the error body for stack traces and secrets. Audit lines (bootstrap, reset-password, logout-all, purge, delete now) go to stdout as JSON with `event=audit`.

## Security and permissions
- **Permission module (`internal/permission`):** `Authorizer.Authorize(ctx, tx, actor, noteID, action) (Granted, error)`. It loads the note row (`FOR SHARE` for read actions, `FOR UPDATE` for write actions, after the advisory lock), applies deny by default (in this phase: the actor must be the owner), then checks the state in the fixed order **permission, then deleted, then purged**, and returns typed errors (`ErrForbiddenOrMissing`, `ErrDeleted`, `ErrPurged`). `Granted` is a struct with unexported fields that only this package can construct; every service function that reads or writes a note, its change rows, its Yjs data or its notices takes a `Granted` (list endpoints filter by audience in SQL). That makes "handlers contain no separate checks" a compile-time property, plus a review item. Existence leak: foreign and missing ids get the same code; a create with a taken id answers the same 409 as any id conflict; timing differences between these are accepted as low risk for unguessable UUIDs (RI17).
- **Route registration:** handlers are registered only through `route(r, spec)` where `spec` names a permission class (`Public`, `Authenticated`, `NoteRead`, `NoteWrite`, `NoteOwnerOnly`, …). A test walks `engine.Routes()` and fails for a route that did not register through the helper, another fails when an authenticated route answers 200 with no token, and another compares the route list with `openapi.yaml`.
- **Authentication:** bearer only; a token in a query string or cookie is not accepted (tested). CORS: allow-list from `CORS_ALLOWED_ORIGINS` (empty by default), no credentials, allowed headers `Authorization, Content-Type, Idempotency-Key, X-Client-Version, X-Client-Platform`.
- **Authboss integration (hypotheses, proven by S2; fallback pre-approved by the user on 2026-11-04):** Authboss `auth` module checks passwords (bcrypt cost 12) through our `ServerStorer`, which loads by email **or** username; our own `ClientStateReadWriter` replaces the cookie store so Authboss reads the bearer header and a successful login mints a session row and returns the token in JSON; `recover`, `confirm` and `register` are not mounted (no sign-up route exists). The `oauth2` module handles Google link-only if it can: our storer refuses to create a user, finds the user by `(provider, subject)` or by a verified email, and links. **If that module cannot do PKCE or cannot refuse creation, Google sign-in uses `golang.org/x/oauth2` and `coreos/go-oidc` directly (pre-approved) while Authboss keeps passwords.** If Authboss cannot serve password sign-in as a bearer API either, the run stops and asks.
- **Secrets:** only from environment (`DATABASE_URL`, `GOOGLE_CLIENT_SECRET`, `POSTGRES_PASSWORD`); `.env` is never read or committed; compose reads it through `env_file`.
- **Containers:** the api container runs as non-root with a read-only root filesystem, `cap_drop: ALL` and `no-new-privileges`; inside the container it listens on `0.0.0.0:8080`, published only as `127.0.0.1:8080:8080`; Postgres is published only on `127.0.0.1:5432` (for tests on the host). `MIGRATE_ON_START` defaults to false in the config and compose sets it to true for local use. Images are pinned by tag and their digests are recorded at build. Profile `tls`: Caddy with its internal CA terminates TLS on `127.0.0.1:8443`, a plain-HTTP listener on `127.0.0.1:8081` answers a redirect, and the api is not published directly; the test fetches the proxy's root certificate from the Caddy container to verify the HTTPS call.
- **Protected areas untouched or handled with care:** `packages/shared` CRDT schema (no change), applied migrations (new files only), `.env*`, the auth package and permission module (review mandatory).

## Configuration (names only; `.env.example`)
`DATABASE_URL`, `POSTGRES_PASSWORD`, `API_ADDR` (default `127.0.0.1:8080`), `MIGRATE_ON_START`, `LOG_LEVEL`, `CORS_ALLOWED_ORIGINS`, `OAUTH_ALLOWED_REDIRECTS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MIN_APP_VERSION`, `PURGE_INTERVAL`, `TRUSTED_PROXIES`, `TEST_DATABASE_ADMIN_URL`.

## Test strategy
- **Unit:** config validation, error mapping, log redaction (deny-list), permission module table tests, throttle math, token hashing, compaction policy, clock-guard logic.
- **Integration (real Postgres):** helper `testdb.New(t)` makes a fresh database from a migrated template inside one shared container (`TEST_DATABASE_ADMIN_URL`), so no container per test on this PC. The helper's HTTP client validates every response against `openapi.yaml` (`kin-openapi`), which is the contract test (AR1.AC2). Tests are tagged `integration` and run with `go test -tags integration ./...`.
- **Concurrency/system:** cursor test; 5-device scripted test and recorded timings; two-client convergence harness with a fake network (drop, delay, reorder) around the live gateway; reconnect storm; one table-driven test for the lock races (purge, restore, delete, append, compaction, recovered copy); fault injection (a failing hook between statements of a multi-row write) as the primary AR9.AC3 test, plus one scripted container kill during a write loop (run once, not looped).
- **Spikes (milestones M1, M2):** `internal/yjs/spike_test.go` with fixtures exported from the P1 editor and a Node script run by the existing pnpm toolchain; the Authboss spike tests in `internal/auth/spike_test.go`, seeded into M4.
- **Contract:** the TS types generation command is run in CI and the generated file compared (a diff fails).
- **Mapping to acceptance criteria:** see the traceability table.

## Traceability
| Design item | Serves |
|-------------|--------|
| openapi.yaml + live-protocol.md, route/doc test, response validation in the test helper, generated TS types, error/pagination conventions, CORS, bearer-only | AR1.AC1-AC5 |
| compose, Dockerfile, Makefile, config, health, logging, migrations with checksums, archive then delete `apps/server` | AR2.AC1-AC5, AR9.AC1-AC2 |
| auth package (Authboss, bearer sessions, throttle, Google link-only), admin CLI | AR3.AC1-AC7 |
| permission module, `Granted`, `route()` helper | AR4.AC1-AC3 |
| notes service, idempotency, change log counter and reader | AR5.AC1-AC6 |
| bodysync, Engine, live gateway, compaction, limits | AR6.AC1-AC6 |
| lifecycle (soft delete, restore, delete now, purge, recovered copy, purged_notes), id conflict | AR7.AC1-AC5 |
| notices, version middleware | AR8.AC1-AC2 |
| log redaction, startup validation, graceful shutdown, transactions, `tls` proxy profile | AR9.AC1-AC4 |

## Alternatives considered
- Change log with a plain sequence or `xmin` horizon: rejected, a plain sequence can skip rows when a lower number commits late, and the horizon method is harder to test; the counter row costs write concurrency we do not need.
- Redis or pub/sub for fan-out: rejected, one instance.
- Per-test containers (testcontainers): rejected for this low-memory PC; one container with a database per test.
- A `note_id` in the socket URL (as in P1): rejected, the id is a message so the same socket can follow several notes and the URL stays free of identifiers.
- Cookie sessions for the browser: rejected for now (bearer only, one mechanism); revisit when the web app exists.
- Storing OAuth provider tokens: rejected, sign-in needs only the identity claims.

## Risks and issues
| ID | Risk or unresolved item | L / I | Affects | Handling and fallback | Decision needed | When |
|----|-------------------------|-------|---------|-----------------------|-----------------|------|
| RI1 | Pure-Go Yjs port is incompatible, slow, or cannot validate cheaply | M / H | Engine, bodysync | Spike S1 with the stated pass numbers; Engine interface lets the port be replaced; fail: stop and ask (Go only) | No (user decided fallback) | M1 |
| RI2 | Authboss cannot be driven as a bearer-token JSON API | M / H | auth | Spike S2 (3-day timebox) with the custom `ClientStateReadWriter` hypothesis; fail: stop and ask, A1 cost noted | No (user decided fallback) | M2 |
| RI3 | Authboss OAuth2 module lacks PKCE, or cannot refuse user creation | M / H | Google link-only | Fallback pre-approved by the user (2026-11-04): `x/oauth2` + `go-oidc` for Google, Authboss for passwords | Done | M2 |
| RI4 | Counter-row lock serializes writers; a stuck transaction blocks all writes | L-M / M | change log | Short transactions; `lock_timeout` and `statement_timeout` enforced in `InTx`; the insert trigger; acceptable at about 10 users | No | M5 |
| RI5 | Compaction races an append or a purge | M / H | bodysync | Advisory lock then `FOR UPDATE`, one table-driven race test | No | M6b, M7 |
| RI6 | A malformed update poisons a note | M / H | bodysync | `Validate` on append (user decided); merge failure sets `compaction_blocked_at` | Done | M6a |
| RI7 | Counter-row `seq` guarantee depends on every writer using `appendChange` | M / H | change log | Trigger rejects a wrong `seq`; tests cover purge, recovered copy, rollback | No | M5 |
| RI8 | Docker or Go on this PC is slow or low on memory | M / M | all tests | One shared Postgres container, serial heavy tests, small images | No | M0 |
| RI9 | Container-kill test is flaky on Windows | M / M | AR9.AC3 | Fault injection is the primary test; the kill runs once; if it stays flaky the wording returns to clarify | Possible | M8 |
| RI10 | OAuth tested only with a fake provider | M / L | AR3.AC6 | Documented as untested against real Google (PR13) | Yes: accept at verify | verify |
| RI11 | Session lifetime (90 days absolute) and throttle numbers are my proposals | L / L | auth | Config constants; change on request | No (default) | before build |
| RI12 | Generated TS types add a build step and a generated file in the shared package | L / L | shared | One `make gen`, CI diff check, file ignored by lint | No | M3 |
| RI13 | Go port licence, maintenance and security audit status (one README lists an audit as open) | M / M | Engine | Recorded in S1; version pinned; the interface lets the port be replaced | No | M1 |
| RI14 | Postgres major version and image tag choice | L / L | compose | `postgres:17-alpine` proposed; verify at M0; digests recorded | No | M0 |
| RI15 | About 34 working days (after the design cuts) versus the 4-5 week roadmap | H / M | schedule | Sizes updated in the plan; re-estimated in tasks; the user sees it | Yes: awareness | tasks |
| RI16 | Address rotation weakens the sign-in throttle (limits are per identifier-and-address pair and per address, in memory) | L-M / M | auth | Accepted for a private server of about 10 users; bcrypt cost 12; revisit with real hosting (P3b) | Yes: accept at verify | verify |
| RI17 | Small timing or response differences could reveal that a note id exists | L / L | permission | Same code for foreign and missing ids; unguessable UUIDs; documented | No | M4 |
| RI18 | A wrong database clock could purge early (no extra brakes by design) | L / H | purge | `now` is a parameter, tests use a fixed clock, 30-day window, audit line per purge; hosting clock sync checked in P3b | Yes: accept at verify | verify |
| RI19 | Purged content can remain in dead tuples, WAL and backups until they age out | M / M | purge | Documented; tests check live data; backups arrive in P3b | Yes: accept at verify | verify |
| RI20 | A recovered copy duplicates content under the editor's account (matters once sharing exists) | L / M | lifecycle | Flagged for P4 | No | P4 |
| RI21 | P1 app still points at the deleted dev server | H / L | mobile | Documented; the editor works offline; P3a-app reconnects | No | M0 |
| RI22 | Requirement wording changed in clarify-by-design (AR6.AC1 validate on append, AR6.AC3 socket semantics) | L / L | requirements | Reworded in 01-requirements.md v3 with the user's answers | Done | now |
