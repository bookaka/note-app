# P3a-app Implementation Plan: sign-in (JWT + refresh), folders API, sync engine

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One account on several devices: email sign-in with JWT and rotating refresh tokens, folders as server records, and a sync engine that drains the P2 outbox and pulls the change feed.

**Architecture:** Server first (apps/api, Go): sessions move to short JWT access tokens checked against a live-session cache plus rotating refresh tokens; a `folders` package mirrors notes through the permission module and the change log. App second (apps/mobile): a platform-free `src/sync/` (API client, session manager, push, pull, loop, live socket) on top of the P2 `LocalStore`, tested in Node with a fake server and, at the end, against the real server with two and five devices.

**Tech Stack:** Go 1.x + Gin + pgx + goose + `github.com/golang-jwt/jwt/v5`; Expo SDK 58, `expo-secure-store`, Yjs, Vitest.

**Spec:** `docs/vibebuild/p3a-app/design.md` (approved 2026-11-15). Also binding: `apps/api/api/openapi.yaml`, `apps/api/api/live-protocol.md`, `docs/vibebuild/PROJECT.md`.

## Global Constraints
- No commits (working agreement): every "commit" step is replaced by the ledger line.
- Protected areas: applied migrations `0001`-`0009` are never edited; new ones are `0010_*`, `0011_*` with `go run ./cmd/migsum` run after adding; the auth package and the permission module change only as this plan says; `packages/shared` CRDT schema is not changed (`pnpm gen:api` regenerates `api.generated.ts`).
- Secrets only from env: `JWT_SIGNING_KEY` (at least 32 bytes after base64 decoding; server refuses to start without it); throwaway passwords and keys live only in the scratchpad.
- Every route goes through `Router.Register` with a permission class; every note or folder access goes through the permission module.
- Access token: JWT HS256, 15 minutes, claims `sub`, `sid`, `iat`, `exp`, `iss` = `note-api`; refresh token: 32 random bytes base64url with prefix `nr_`, SHA-256 stored, 90 days sliding, session cap 365 days, reuse grace 30 s.
- Sign-in identifier is an email only; a username gets the same 401 as a wrong password and counts toward the throttle.
- Password: 12 to 1024 bytes, bcrypt cost 12 (unchanged).
- Folder name 1-200 characters; errors `folder_cycle` (409), `folder_unavailable` (409), `id_unavailable` (409).
- App sync timing: pass every 3 s in the foreground while online, 1 s after a local change, backoff 1 s doubling to 60 s with jitter; socket 4006 retry 0.5 s doubling to 30 s; no background sync.
- Release builds refuse `http://` server addresses; development builds allow them.
- All UI text in both catalogs (`src/i18n/vi.ts`, `en.ts`); the hard-coded-text scan stays green.
- Sync and offline-queue code has tests, including two-device conflicts.
- **Time (user rule 2026-11-15):** every stored and transmitted time is UTC. Server: `timestamptz` columns, JSON times are RFC 3339 in UTC with a `Z` suffix, JWT `iat`/`exp` are Unix seconds. App: times stored as UTC milliseconds since the epoch (as in P2); server strings are parsed with `Date.parse` and checked to carry `Z`; nothing is stored as local time. Conversion to the device's time zone happens only when text is shown (`Intl.DateTimeFormat` with the device zone), and "today"/"yesterday" are decided by the calendar day in that zone. Ordering and conflicts never use the device clock (server versions and `seq` decide); the app estimates the device clock's offset from the server's `Date` header and uses it for token expiry decisions.

## Review Focus
1. A request that succeeded on the server whose answer was lost (network drop after commit): the retry with the same `Idempotency-Key` gets the stored answer; no duplicate note or folder. Test in Task 15.
2. A device clock hours off: the app still refreshes (on 401) and syncs; it never loops on refresh. Test in Task 12.
3. Sign-out (or a session ended elsewhere) while a sync pass is in flight: the pass writes nothing into the wiped space and resurrects nothing. Test in Task 18.
4. First sync of a device with a long feed, killed half way: it resumes from the saved cursor with no duplicate and no skipped row. Test in Task 17.
5. An edit made offline on a note another device deleted: a recovered copy arrives with a notice, the deleted note stays deleted, no text is lost. Test in Task 22.

---

## Part A: server sessions and sign-in

### Task 1: JWT signing and verification

**Files:**
- Create: `apps/api/internal/auth/jwt.go`, `apps/api/internal/auth/jwt_test.go`
- Modify: `apps/api/internal/config/config.go` (+ `config_test.go`), `apps/api/.env.example` (name only), `apps/api/go.mod`

**Interfaces:**
- Produces: `type Claims struct { UserID, SessionID string; IssuedAt, ExpiresAt time.Time }`; `func NewTokens(key []byte, now func() time.Time) (*Tokens, error)` (error when `len(key) < 32`); `func (t *Tokens) Issue(userID, sessionID string) (token string, expires time.Time, err error)`; `func (t *Tokens) Verify(token string) (Claims, error)` returning `ErrNoSession` for every bad token; const `AccessLifetime = 15 * time.Minute`, `Issuer = "note-api"`; `config.Config.JWTSigningKey []byte` from `JWT_SIGNING_KEY` (base64).

- [ ] **Step 1: Write the failing tests** in `jwt_test.go`: `TestIssueVerifyRoundTrip` (claims equal, `exp - iat == 15m`); `TestVerifyRefusesExpired` (clock +15m+1s → `ErrNoSession`); `TestVerifyRefusesWrongKey`; `TestVerifyRefusesAlgNone` and `TestVerifyRefusesHS512` (hand-built tokens); `TestVerifyRefusesWrongIssuer`; `TestVerifyRefusesTampered` (one payload byte changed); `TestNewTokensShortKey` (31 bytes → error). In `config_test.go`: missing `JWT_SIGNING_KEY` and a key under 32 bytes are reported.
- [ ] **Step 2: Run** `cd apps/api && go test ./internal/auth/ ./internal/config/` — FAIL (undefined `NewTokens`).
- [ ] **Step 3: Implement** with `jwt.NewWithClaims(jwt.SigningMethodHS256, …)` and `jwt.Parse` with `jwt.WithValidMethods([]string{"HS256"})`, `jwt.WithIssuer(Issuer)`, `jwt.WithTimeFunc(now)`, `jwt.WithExpirationRequired()`; leeway 0.
- [ ] **Step 4: Run** the same command — PASS; `pnpm api:vet` clean.

### Task 2: Session store with refresh tokens (migration 0010)

**Files:**
- Create: `apps/api/internal/db/migrations/0010_refresh_sessions.sql`
- Modify: `apps/api/internal/db/migrations.sum`, `apps/api/internal/auth/types.go`, `apps/api/internal/auth/pgstore.go`, `apps/api/internal/auth/memstore_test.go`, `apps/api/internal/auth/pgstore_integration_test.go`

**Interfaces:**
- Consumes: `Tokens` (Task 1).
- Produces: `type Pair struct { AccessToken string; AccessExpires time.Time; RefreshToken string; RefreshExpires time.Time; SessionID string }`; the `Sessions` interface becomes:
  `Create(ctx, userID, label string) (Pair, error)`; `Refresh(ctx, refreshToken string) (Pair, error)`; `Alive(ctx, sessionID string) (userID string, err error)`; `Revoke(ctx, sessionID string) error`; `RevokeAll(ctx, userID string) error`; `RevokeOthersTx(ctx, tx pgx.Tx, userID, keepSessionID string) error`.
- Migration 0010: `sessions` gains `refresh_hash bytea unique null`, `prev_refresh_hash bytea null`, `rotation int not null default 0`, `refresh_salt bytea null` (16 random bytes per session), `rotated_at timestamptz null`, `refresh_expires_at timestamptz null`, `hard_expires_at timestamptz null`; existing rows are revoked (`revoked_at = now()`), since `ns_` tokens stop working. No refresh token is ever stored in clear.

- [ ] **Step 1: Write the failing integration tests** (`pgstore_integration_test.go`, injected clock): `TestCreateGivesPair` (refresh prefix `nr_`, refresh expiry = now+90d, access verifies with `sid`); `TestRefreshRotates` (old refresh refused after 30 s, new one works, expiry slides to now+90d); `TestRefreshGraceReturnsSamePair` (same old token twice within 30 s → identical `Pair`); `TestRefreshReuseEndsSession` (old token after 31 s → `ErrNoSession` and the session is revoked, so the newest refresh also fails); `TestRefreshAfter90DaysIdle` fails; `TestHardCap365Days` (refresh every 80 days, fails after day 365); `TestAliveAndRevoke`; `TestRevokeAllAnnounces` (notification channel payload has ids only); `TestRevokeOthersKeepsOne`; `TestRefreshDisabledUser` fails. Same cases on the in-memory store in `memstore_test.go`.
- [ ] **Step 2: Run** `go test -tags integration ./internal/auth/` with `TEST_DATABASE_ADMIN_URL` set (scratchpad `it.sh`) — FAIL.
- [ ] **Step 3: Implement.** Rotation in one transaction with `SELECT … FOR UPDATE` on the session found by `refresh_hash` or `prev_refresh_hash`. So a grace replay returns the same new refresh token without storing it in clear, the token for rotation `n` is derived: `"nr_" + base64url(HMAC-SHA256(refreshKey, sessionID || refresh_salt || n))`, where `refreshKey = HKDF-SHA256(JWT_SIGNING_KEY, info "note-api refresh v1")` (a separate sub-key, never the JWT key itself). Deriving it needs both the server key and the database row. The access token in a replay is issued fresh with the same `sid`. Write the migration, then `go run ./cmd/migsum`.
- [ ] **Step 4: Run** unit and integration tests for `./internal/auth/` and `./internal/db/` (manifest test) — PASS.

### Task 3: HTTP sign-in, refresh, middleware, sign-out

**Files:**
- Modify: `apps/api/internal/httpapi/auth_handlers.go`, `middleware.go`, `auth_integration_test.go`, `contract_test.go`, `apps/api/internal/auth/boss.go`, `pgstore.go` (`FindByIdentifier` → email only), `apps/api/api/openapi.yaml`, `apps/api/cmd/api/main.go` (wiring), `packages/shared/src/api.generated.ts` (via `pnpm gen:api`)
- Create: `apps/api/internal/auth/alive_cache.go` (+ `_test.go`)

**Interfaces:**
- Consumes: `Tokens`, `Sessions` (Tasks 1-2).
- Produces: `POST /v1/auth/login {email, password}` → `LoginResponse {access_token, access_expires_at, refresh_token, refresh_expires_at, user}`; `POST /v1/auth/refresh {refresh_token}` → same shape without `user`, Public, throttled 30/min per address (429 + `Retry-After`); `authn()` accepts a JWT, sets `ctxUserID` and `ctxSessionID`; logout ends `ctxSessionID`; `auth.NewAliveCache(sessions Sessions, ttl time.Duration)` with `Alive(ctx, sid)` cached 30 s and `Forget(sessionID)` / `ForgetUser(userID)` called from the revoke listener.

- [ ] **Step 1: Write the failing tests:** `TestLoginEmailOnly` (email → 200 with both tokens; username → 401 `unauthenticated`, same body as a wrong password; both count toward the throttle); `TestLoginAnswerNotCached` (`Cache-Control: no-store`); `TestRefreshEndpoint` (200, rotated; reused after grace → 401); `TestAuthnRefusesOldOpaqueToken` (`ns_…` → 401); `TestRevokedSessionRefusedAtOnce` (logout-all from another process via the admin path → next request 401 without waiting for the 30 s cache, because the listener calls `ForgetUser`); `TestAuthnDatabaseFailureIs500`; `TestTimesAreUTC` (with the server process in `TZ=Asia/Ho_Chi_Minh` and the database session in another zone, every time in the login, note and change answers ends in `Z` and equals the stored instant); `TestNoTokenInLogs` (extend the redaction test with `nr_` and JWT shapes); contract test covers the new paths.
- [ ] **Step 2: Run** `go test ./internal/httpapi/` and the integration set — FAIL.
- [ ] **Step 3: Implement**; OpenAPI: `LoginRequest` becomes `{email (format email, maxLength 320), password}`, add `RefreshRequest`, `TokenPair`; `pnpm gen:api`.
- [ ] **Step 4: Run** unit + integration for `./internal/httpapi/ ./internal/auth/`, `pnpm typecheck` — PASS.

### Task 4: Live socket, Google exchange and operator commands on the new sessions

**Files:**
- Modify: `apps/api/internal/live/*` (auth frame), `apps/api/internal/httpapi/google_handlers.go` (exchange answers a `TokenPair`), `apps/api/internal/admin/cli.go`, `admin.go` (`reset-password --email`), their tests, `apps/api/api/live-protocol.md`, `openapi.yaml`

**Interfaces:**
- Consumes: `Tokens.Verify`, `AliveCache`, `Sessions.Create`.
- Produces: socket `auth` frame `{"t":"auth","token":"<access JWT>","client_version":"…"}`; a socket stays open past the token's expiry and closes with 4002 when its session ends.

- [ ] **Step 1: Write the failing tests:** `TestSocketAuthWithJWT`; `TestSocketSurvivesTokenExpiry` (clock +16 min, socket still relays); `TestSocketClosedOnLogoutAll` (4002); `TestExchangeReturnsPair`; `TestResetPasswordByEmail` (ends every session; `--identifier` gone).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm api:test`, integration for `./internal/live/ ./internal/httpapi/ ./internal/admin/ ./internal/e2e/` — PASS.

### Task 5: Change password

**Files:**
- Modify: `apps/api/internal/httpapi/auth_handlers.go`, `auth_integration_test.go`, `apps/api/internal/auth/password.go`, `openapi.yaml`, `api.generated.ts`

**Interfaces:**
- Produces: `POST /v1/auth/password {current_password, new_password}` (Authenticated) → 200 `TokenPair` for this device; 400 `validation_failed` for a new password under 12 or over 1024 bytes; 401 for a wrong current password (throttled with the sign-in throttle, keyed by user id + address).

- [ ] **Step 1: Write the failing tests:** `TestChangePasswordEndsOtherSessions` (devices B and C get 401 at once, A keeps working with the returned pair, the old password no longer signs in, the new one does); `TestChangePasswordWrongCurrent` (401, nothing changed, counts toward the throttle); `TestChangePasswordTooShort` (400); `TestChangePasswordOneTransaction` (fault between hash update and revoke → nothing changed).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (hash, `RevokeOthersTx`, new pair for the current session id in one transaction). **Step 4: Run** — PASS.

## Part B: server folders

### Task 6: Migration 0011 and the change log for folders

**Files:**
- Create: `apps/api/internal/db/migrations/0011_folders.sql`
- Modify: `migrations.sum`, `apps/api/internal/changelog/changelog.go` (+ integration test), `apps/api/internal/notes/changes.go`

**Interfaces:**
- Produces: table `folders` (design "Data"); `notes.folder_id uuid null references folders`, `notes.deleted_with uuid null`; `change_log.entity text not null default 'note' check (entity in ('note','folder'))`, `change_log.folder_id uuid null`, `note_id` nullable, check `(entity='note') = (note_id is not null)` and `(entity='folder') = (folder_id is not null)`; `changelog.AppendFolder(ctx, tx, audience, folderID, kind string, version int64) (int64, error)`; `changelog.Change` gains `Entity`, `FolderID`; `notes.Change` (feed) gains `Entity`, `FolderID`, `Folder *folders.Folder` (embedded via an interface to avoid a cycle: `notes.FolderLoader`).

- [ ] **Step 1: Write the failing tests:** `TestAppendFolderKeepsSeqOrder` (notes and folders interleaved, one counter); `TestChangeRowCheck` (a row with both ids or none is refused by the database); `TestMigrationKeepsOldRows` (rows from 0005 still read as `entity='note'`).
- [ ] **Step 2: Run** integration for `./internal/changelog/ ./internal/db/` — FAIL. **Step 3: Implement** + `migsum`. **Step 4: Run** — PASS.

### Task 7: Permission module: folders

**Files:**
- Modify: `apps/api/internal/permission/permission.go`, `decide_test.go`, `permission_integration_test.go`, `unforgeable_test.go`

**Interfaces:**
- Produces: `func (a *Authorizer) AuthorizeFolder(ctx, tx pgx.Tx, actor, folderID string, action Action) (FolderGranted, error)` with the same actions and errors as notes (owner only; `ErrForbiddenOrMissing` for not yours / missing / malformed, `ErrDeleted`, `ErrPurged`); `FolderGranted` methods `Valid`, `Is`, `HeldBy(tx)`, `FolderID`, `Actor`, `Version`, `Deleted`; `func (a *Authorizer) MaintainFolder(ctx, tx, folderID) (FolderGranted, error)` for the purge job; `FolderGranted` cannot be built outside the package (unforgeable test).

- [ ] **Step 1: Write the failing tests:** table test of `decide` for folders (owner × state × action); `TestAuthorizeFolderOtherOwner` (same error as missing); `TestAuthorizeFolderLocksRow` (`FOR UPDATE` held by the tx); unforgeable test extended to `FolderGranted`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** by reusing `decide`. **Step 4: Run** unit + integration for `./internal/permission/` — PASS.

### Task 8: Folders service and routes (create, patch, list)

**Files:**
- Create: `apps/api/internal/folders/folders.go`, `folders_integration_test.go`, `apps/api/internal/httpapi/folders_handlers.go`, `folders_integration_test.go`
- Modify: `apps/api/internal/notes/notes.go` (`CreateInput`/`PatchInput` take `FolderID *string`; `folder` text no longer accepted), `notes_integration_test.go`, `openapi.yaml`, `api.generated.ts`, `cmd/api/main.go`, `route` registrations (new permission classes `FolderWrite`, `FolderOwnerOnly`, `FolderRead`)

**Interfaces:**
- Consumes: `AuthorizeFolder` (Task 7), `AppendFolder` (Task 6), idempotency helpers `notes.ClaimKey`/`StoreReply`.
- Produces: `folders.Service` with `Create(ctx, scope, key, CreateInput{ID, Name, ParentID *string}) (Reply, error)`, `Patch(ctx, scope, id, key, PatchInput{BaseVersion int64; Name, ParentID *string; ClearParent bool}) (Reply, error)`, `List(ctx, scope, limit int, after string) (ListResult, error)`; errors `ErrCycle` → 409 `folder_cycle`, `ErrUnavailable` → 409 `folder_unavailable`; routes `POST /v1/folders`, `GET /v1/folders`, `PATCH /v1/folders/:id`; `Folder` JSON `{id, name, parent_id, version, deleted_at, purge_after, deleted_with, created_at, updated_at}`; `Note` JSON gains `folder_id`, `deleted_with`.

- [ ] **Step 1: Write the failing tests:** create with client id; `id_unavailable` for an id owned by another user (same body as any conflict); patch last-write-wins with `superseded`; `TestMoveIntoOwnSubfolderRefused`; `TestConcurrentCrossMovesNoCycle` (two goroutines move A under B and B under A at once: exactly one succeeds, the tree has no cycle; the check runs under `pg_advisory_xact_lock(hashtext(owner_id))`); `TestCreateIntoBinnedFolderRefused`; note create/patch with `folder_id` of another user's folder → `folder_unavailable`; name of 0 or 201 characters → 400; idempotent replay returns the stored reply; every write appends one folder change row; HTTP tests for each route's status codes; contract test.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** unit + integration for `./internal/folders/ ./internal/notes/ ./internal/httpapi/`, `pnpm typecheck` — PASS.

### Task 9: Folder delete, restore, delete now, purge; notes `deleted_with`

**Files:**
- Modify: `apps/api/internal/folders/folders.go`, `apps/api/internal/lifecycle/lifecycle.go` (note delete takes `deletedWith`; purge job also purges folders), their integration tests, `apps/api/internal/httpapi/folders_handlers.go`, `lifecycle_handlers.go`, `openapi.yaml`, `api.generated.ts`

**Interfaces:**
- Produces: `DELETE /v1/folders/:id?deleted_with=<uuid>` (soft, 30 days), `POST /v1/folders/:id/restore`, `DELETE /v1/folders/:id/permanent`; `DELETE /v1/notes/:id?deleted_with=<uuid>`; `deleted_with` must be a folder of the same owner or is refused with 400; restoring a folder whose parent is gone or binned moves it to the top level (`parent_id` null, change row); purge (job or delete now) nulls `folder_id`/`parent_id` of rows not purged with it and appends a change row for each.

- [ ] **Step 1: Write the failing tests:** soft delete then restore within 30 days; restore after 30 days → 410; delete now purges and survivors move to the top (one change row each); `TestPurgeJobPurgesFolders` (injected clock); `deleted_with` round-trips in the feed for notes and folders; restore of a note whose folder is binned moves it to the top (existing rule, now with `folder_id`).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** full `pnpm api:test` and `go test -tags integration ./...` (scratchpad `it.sh`) — PASS, including the existing e2e five-device and race tests.

## Part C: app sign-in and spaces

### Task 10: Local schema v2 and spaces

**Files:**
- Modify: `apps/mobile/src/store/schema.ts` (+ test), `index.ts` (+ test), `context.ts`, `outbox.ts`
- Create: `apps/mobile/src/store/spaces.ts`, `spaces.test.ts`

**Interfaces:**
- Produces: schema v2 adds `outbox.attempted_at INTEGER`, `sync_state(space TEXT PRIMARY KEY, cursor INTEGER NOT NULL DEFAULT 0, last_pull_at INTEGER, last_error TEXT)`, `doc_queue(note_id TEXT PRIMARY KEY, space TEXT NOT NULL, queued_at INTEGER NOT NULL)` (notes whose body must be fetched; survives a kill), `sync_warnings(id INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL)`; `LocalStore.space` getter and `useSpace(space: string): void` (notifies); `spaceCounts(space): {notes: number; folders: number}`; `adoptGuest(space: string): number` (moves every guest row, including outbox rows, in one transaction; returns notes moved); `wipeSpace(space: string): void` (notes, folders, bodies, text, search rows, outbox, sync_state of that space, one transaction); `unsentCount(): number` (outbox rows plus pending body rows of the current space).

- [ ] **Step 1: Write the failing tests:** v1 database migrates to v2 keeping every row; `useSpace` hides the other space's notes from lists, search, tags, trash and folder tree; `adoptGuest` moves notes, folders, bodies and outbox rows and leaves the guest space empty; `wipeSpace` leaves nothing of that space and does not touch the guest space; a fault inside `wipeSpace` changes nothing (`faultyDb`); `unsentCount` counts outbox and pending bodies.
- [ ] **Step 2: Run** `npx vitest run apps/mobile/src/store` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 11: API client

**Files:**
- Create: `apps/mobile/src/sync/api.ts`, `api.test.ts`, `apps/mobile/src/sync/fake-server.ts` (test helper: an in-memory implementation of the routes the app uses, shared by later tasks)

**Interfaces:**
- Produces: `type FetchLike = (url: string, init: {method: string; headers: Record<string,string>; body?: string}) => Promise<{status: number; headers: {get(n: string): string | null}; text(): Promise<string>}>`; `class ApiClient { constructor(o: {baseUrl: string; fetch: FetchLike; clientVersion: string; platform: string; accessToken: () => Promise<string | null>; onUnauthorized: () => Promise<boolean>; allowHttp: boolean}); request<T>(method: string, path: string, o?: {body?: unknown; idempotencyKey?: string; auth?: boolean}): Promise<T> }`; errors `ApiError {status: number; code: string}`, `NetworkError`, `UpgradeRequiredError`, `SessionEndedError`, `InsecureServerError`; `clockOffsetMs: number` (server `Date` header minus the device clock at receipt, smoothed over the last answers, 0 until known) and `serverNow(): number` (device UTC ms + offset); `parseServerTime(s: string): number` (UTC ms; throws on a string without `Z` or an offset).

- [ ] **Step 1: Write the failing tests:** sends `Authorization`, `X-Client-Version`, `X-Client-Platform`, `Idempotency-Key`; `http://` base URL with `allowHttp: false` → `InsecureServerError` before any fetch (TLS guard, design "Testing"); 401 calls `onUnauthorized` once and repeats the request once, a second 401 → `SessionEndedError`; 426 → `UpgradeRequiredError`; fetch rejection → `NetworkError`; 429 exposes `retryAfterMs`; error bodies map to `ApiError.code`; `clockOffsetMs` follows a `Date` header 3 h ahead; `parseServerTime("2026-11-15T03:00:00Z")` equals `Date.UTC(2026, 10, 15, 3)` and a string without a zone throws.
- [ ] **Step 2: Run** `npx vitest run apps/mobile/src/sync` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 12: Session manager

**Files:**
- Create: `apps/mobile/src/sync/session.ts`, `session.test.ts`, `apps/mobile/src/sync/secure-storage.ts` (`expo-secure-store` adapter; memory version for tests)
- Modify: `apps/mobile/package.json` (`npx expo install expo-secure-store`)

**Interfaces:**
- Consumes: `ApiClient` (Task 11), `LocalStore` spaces (Task 10).
- Produces: `interface SecureStorage { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void>; remove(k: string): Promise<void> }`; `class SessionManager { state: "signed_out" | "signed_in" | "ended"; userId: string | null; email: string | null; signIn(email: string, password: string): Promise<void>; accessToken(): Promise<string | null>; refresh(): Promise<boolean>; signOut(): Promise<void>; signOutEverywhere(): Promise<void>; changePassword(current: string, next: string): Promise<void>; subscribe(l: () => void): () => void }`; storage keys `session.refresh`, `session.user`, `session.email`.

- [ ] **Step 1: Write the failing tests:** sign-in stores the refresh token and switches the store to `user:<id>`; an invalid email shape is refused before any request; `accessToken()` refreshes when under 60 s are left, measured with `api.serverNow()` against the server's `access_expires_at`; **two parallel `accessToken()` calls cause one refresh**; `TestClockHoursOff` (device clock 3 h ahead and 3 h behind: requests still succeed through the 401 → refresh path, at most one refresh per 401, no loop — Review Focus 2); refresh failure → `state = "ended"`, local data kept; `signOut` calls logout, wipes the space, removes the keys (even when the server is unreachable); `changePassword` stores the returned pair; `signOutEverywhere` then ends this device too.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 13: Sign-in, account settings and guest upload screens

**Files:**
- Create: `apps/mobile/app/sign-in.tsx`, `apps/mobile/src/components/guest-upload-dialog.tsx`, `apps/mobile/src/components/password-dialog.tsx`, `apps/mobile/src/sync/provider.tsx` (`SyncProvider`, `useSession`)
- Modify: `apps/mobile/app/_layout.tsx`, `app/(main)/settings.tsx`, `src/components/folder-drawer.tsx` (account line), `src/i18n/vi.ts`, `en.ts`, `src/errors.ts` (+ test), `apps/mobile/app.json` (server URL in `extra`)

**Interfaces:**
- Consumes: `SessionManager`, `LocalStore.adoptGuest`, `spaceCounts`, `unsentCount`.
- Produces: settings items "Sign in", "Change password", "Sign out", "Sign out on every device", "Upload notes made before sign-in" (the "Sync warnings" list is added in Task 18); development builds show an editable server address.

- [ ] **Step 1: Write the failing tests:** `errorKey` maps `SessionEndedError`, `UpgradeRequiredError`, `NetworkError`, `InsecureServerError`, `ApiError` 401/429/400 to catalog keys; catalogs have the new keys in both languages; the screen scan stays green.
- [ ] **Step 2: Run** `npx vitest run apps/mobile/src` — FAIL. **Step 3: Implement** the screens: sign-out with unsent changes shows "N changes not sent yet" with "Sync first" and "Sign out anyway"; after the first sign-in with guest rows the upload dialog asks; "No" keeps them in the guest space. **Step 4: Run** `pnpm test`, `pnpm typecheck`, `pnpm lint` — PASS.

## Part D: app sync

### Task 14: Outbox merge and request mapping

**Files:**
- Create: `apps/mobile/src/sync/requests.ts`, `requests.test.ts`, `apps/mobile/src/store/outbox-merge.ts`, `outbox-merge.test.ts`

**Interfaces:**
- Produces: `mergeOutbox(ctx: StoreContext): void` (one transaction; only rows with `attempted_at IS NULL`; per entity: create + later updates/moves → one create with the latest fields; consecutive updates/moves → one update; create … delete/purge of a never-sent entity → all rows removed; delete then restore unattempted → both removed; order across entities kept); `toRequest(row: OutboxRow, local: {version: number}): {method: string; path: string; body?: unknown; idempotencyKey: string} | null`.
- [ ] **Step 1: Write the failing tests** for each merge rule above and for each mapping (`note`/`folder` × `create|update|move|delete|restore|purge`; delete carries `deleted_with`; update carries `base_version`; a row with `attempted_at` is never merged).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; P2 rows recorded per branch item (folder delete) map to one request each. **Step 4: Run** — PASS.

### Task 15: Push (metadata and bodies)

**Files:**
- Create: `apps/mobile/src/sync/push.ts`, `push.test.ts`
- Modify: `apps/mobile/src/store/index.ts` (sync helpers), `src/store/bodies.ts`

**Interfaces:**
- Consumes: `mergeOutbox`, `toRequest`, `ApiClient`.
- Produces: store helpers `nextOutbox(): OutboxRow | undefined`, `markAttempted(id)`, `completeOutbox(id, server: RemoteNote | RemoteFolder)` (deletes the row and applies the server's fields and version in one transaction), `dropOutbox(id)`, `pendingBodies(limit: number): {id: number; noteId: string; data: Uint8Array}[]`, `markBodiesSent(ids: number[])`, `recordSyncWarning(w: {entity: "note" | "folder"; id: string; code: string})` and `syncWarnings(): SyncWarning[]` (a `sync_warnings` table added to schema v2 in Task 10, last 50 kept per space, wiped with the space); `push(store, api): Promise<{sent: number; dropped: number; stoppedBy?: "network" | "server" | "session" | "upgrade"}>`; `RemoteNote`/`RemoteFolder` = the generated API types.

- [ ] **Step 1: Write the failing tests** (with `fake-server.ts`): rows sent in id order; `superseded` applies the server's fields; 404/409 `folder_cycle`/`folder_unavailable`/410 drop the row, re-read the entity and record a warning; network error stops the pass and leaves the row with `attempted_at` set; **`TestLostAnswerReplay`** (fake server commits then drops the answer: the retry sends the same key and body and the server holds one note — Review Focus 1); bodies are sent only after the note's create succeeded; a body `rejected`/410 marks it sent and leaves the recovered copy to the feed; a fault in `completeOutbox` leaves the row for a retry.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 16: Apply remote changes

**Files:**
- Create: `apps/mobile/src/store/remote.ts`, `remote.test.ts`

**Interfaces:**
- Also modifies: `apps/mobile/src/i18n/index.ts` (+ test): `formatRelativeDate(lang, ms, now, timeZone?)` decides today/yesterday by the calendar day in `timeZone` (default: the device zone from `Intl.DateTimeFormat().resolvedOptions().timeZone`).
- Produces: `applyRemoteNote(ctx, n: RemoteNote): void` (server times converted with `parseServerTime` to UTC ms), `applyRemoteFolder(ctx, f: RemoteFolder): void`, `removePurged(ctx, entity: "note" | "folder", id: string): void`, `storeRemoteBody(ctx, noteId: string, update: Uint8Array): void` (pending 0, refreshes text and search); rules: skip when the entity has an unsent outbox row; skip when the remote version is not newer; tombstones keep `deleted_with`; a note whose folder is not known yet keeps `folder_id` and shows at the top level until the folder arrives; no outbox row is ever written by these functions.
- [ ] **Step 1: Write the failing tests** for each rule, plus: a remote rename of a folder renames it in the tree; remote delete with `deleted_with` shows the branch as one trash item; a remote body merges with a local unsent edit (both texts present); a note updated at `2026-11-14T18:30:00Z` shows "today" for `timeZone: "Asia/Ho_Chi_Minh"` (01:30 on the 15th) and "yesterday" for `"UTC"` when now is `2026-11-15T03:00:00Z`; stored `updated_at` equals `Date.UTC(2026, 10, 14, 18, 30)`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 17: Pull (change feed and documents)

**Files:**
- Create: `apps/mobile/src/sync/pull.ts`, `pull.test.ts`

**Interfaces:**
- Consumes: `applyRemote*` (Task 16), `ApiClient`.
- Produces: `pull(store, api, o?: {openNoteId?: string; docConcurrency?: number}): Promise<{applied: number; docs: number}>`; the cursor and the rows of one page are applied in one transaction; every newer note upsert queues `GET /v1/notes/{id}/doc` (skipped for `openNoteId`), fetched 3 at a time after the pages; the queue is the `doc_queue` table (Task 10), written in the same transaction as the page, and a row leaves it only when its doc is stored, so failed fetches are retried next pass.
- [ ] **Step 1: Write the failing tests:** pages until `has_more` is false; **`TestKilledMidFeedResumes`** (fault after page 2 of 5: restart from the saved cursor, final state equal to an uninterrupted run, no duplicate body rows — Review Focus 4); purged rows remove the entity; doc fetch failure retried next pass.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 18: Sync loop and status

**Files:**
- Create: `apps/mobile/src/sync/loop.ts`, `loop.test.ts`, `apps/mobile/src/components/sync-status.tsx`
- Modify: `apps/mobile/src/sync/provider.tsx`, `src/components/folder-drawer.tsx`, catalogs

**Interfaces:**
- Produces: `class SyncLoop { constructor(o: {store; api; session; now; setTimer; clearTimer}); start(): void; stop(): void; poke(): void; status: SyncStatus; subscribe(l): () => void }`, `type SyncStatus = {kind: "synced" | "syncing" | "offline" | "signed_out" | "session_ended" | "update_needed"; waiting: number}`; one pass at a time; pass = push, pull, notices. Settings gains a "Sync warnings" list: the changes the server refused (Task 15 records each dropped row as `{entity, id, code, at}` through a store helper `syncWarnings(): SyncWarning[]` it adds, kept to the last 50), with an empty state.
- [ ] **Step 1: Write the failing tests** (fake timers): pass every 3 s; `poke()` → pass after 1 s; backoff 1 s doubling to 60 s with jitter after network errors, reset on success; `UpgradeRequiredError` → `update_needed`, no more passes until restart, local writes still work; **`TestSignOutDuringPass`** (sign-out while a pull is waiting on the network: the late answer writes nothing and the wiped space stays empty — Review Focus 3); `stop()` when the app goes to the background (AppState wiring is covered by the provider, checked by hand).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

### Task 19: Live socket for the open note

**Files:**
- Create: `apps/mobile/src/sync/live.ts`, `live.test.ts`
- Modify: `apps/mobile/src/doc-host.ts` (+ test: `applyRemote(update: Uint8Array)` applies with origin `"remote"` and forwards to the web view), `apps/mobile/app/note/[id].tsx`
- Delete: `apps/mobile/src/sync-client.ts`, `sync-client.test.ts` (P1 protocol)

**Interfaces:**
- Produces: `class LiveClient { constructor(o: {url: string; createSocket: (url: string) => SocketLike; accessToken: () => Promise<string | null>; clientVersion: string; onUpdate: (noteId: string, update: Uint8Array) => void; onAck: (ref: string) => void; onRejected: (r: {noteId: string; ref: string; reason: string; recoveredNoteId?: string}) => void; onSessionEnded: () => void; onUpgradeRequired: () => void}); follow(noteId: string, stateVector?: Uint8Array): void; unfollow(noteId: string): void; send(noteId: string, update: Uint8Array, ref: string): boolean; close(): void }`; body rows are marked sent on `ack` (the ref is the body row id).
- [ ] **Step 1: Write the failing tests** (fake socket): first frame is `auth` with the access token; `sync` frames applied, several in a row too; relayed `update` reaches `onUpdate`; `ack` marks the row; 4006 → reconnect after 0.5 s doubling to 30 s with jitter; 4002 → `onSessionEnded`; 4426 → `onUpgradeRequired`; reconnect re-follows and re-sends unacked rows.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; the note screen follows its note while online and the loop skips its doc fetch. **Step 4: Run** `pnpm test` — PASS.

### Task 20: Notices

**Files:**
- Create: `apps/mobile/app/(main)/notices.tsx`, `apps/mobile/src/sync/notices.ts`, `notices.test.ts`
- Modify: `src/components/folder-drawer.tsx` (badge), catalogs

**Interfaces:**
- Produces: `fetchNotices(api): Promise<Notice[]>` (unread), `markRead(api, id)`; notice kinds known today (`recovered_copy`) render a catalog text with the note's local title when known; unknown kinds render a generic text.
- [ ] **Step 1: Write the failing tests** for fetch, mark read and the text of each kind in both languages. **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.

## Part E: evidence

### Task 21: Two-device harness against the real server

**Files:**
- Create: `scripts/sync-e2e.mjs`, `apps/mobile/src/sync/e2e/harness.ts`, `apps/mobile/src/sync/e2e/two-devices.e2e.ts`, `apps/mobile/vitest.e2e.config.ts`
- Modify: root `package.json` (`"sync:e2e": "node scripts/sync-e2e.mjs"`), `vitest.config.*` (exclude `*.e2e.ts` from `pnpm test`)

**Interfaces:**
- Produces: `scripts/sync-e2e.mjs` creates a throwaway database from `TEST_DATABASE_ADMIN_URL`, generates a random `JWT_SIGNING_KEY` in memory, runs `go run ./cmd/api` on a free port, bootstraps one account with a random password piped on stdin, runs the e2e suite with `NOTE_E2E_URL`, `NOTE_E2E_EMAIL`, `NOTE_E2E_PASSWORD`, then stops the server and drops the database; `harness.ts` `makeDevice(name): Promise<{store: LocalStore; session: SessionManager; loop: SyncLoop}>` over `node-db` and real `fetch`.
- [ ] **Step 1: Write the tests:** `create on A appears on B` with the measured time asserted under 5000 ms and printed (R2.AC1); `delete on A disappears on B` (R2.AC3); `offline edits on A arrive after reconnect` (R3.AC2); `both offline edit one note, both texts present on both` (R3.AC3); `rename race: both end with the server's last write`; `folder cross-move race: both trees equal, no cycle`; `logout-all on A ends B at once`; `change password on A ends B, A keeps syncing`.
- [ ] **Step 2: Run** `pnpm sync:e2e` — the new tests fail only where something is wrong; fix the cause (systematic debugging), never the assertion.
- [ ] **Step 3: Run** until green; record timings.

### Task 22: Five devices, consent, wipe, kill safety, recovered copy, required update

**Files:**
- Create: `apps/mobile/src/sync/e2e/more.e2e.ts`

- [ ] **Step 1: Write the tests:** `five devices edit at once, all converge, nothing lost` (R2.AC2); `guest notes upload only after yes, stay local after no` (R7.AC6); `sign-out wipes the space and the next sign-in pulls it back`; `kill between push and completeOutbox: restart sends nothing twice` (R7.AC3, fault through the `Db` wrapper); **`offline edit on a note deleted elsewhere: recovered copy and notice, deleted note stays deleted`** (R7.AC5 — Review Focus 5); `restore within 30 days from another device` (R7.AC1); `delete now from A purges on B` (R7.AC4); `server MIN_APP_VERSION above the app: sync pauses, local edits still saved` (R3.AC5).
- [ ] **Step 2: Run** `pnpm sync:e2e` — fix causes until green.

### Task 23: Devices, records

**Files:**
- Create: `docs/vibebuild/p3a-app/manual-checks.md`, `STATUS.md`
- Modify: `docs/vibebuild/ROADMAP.md` (P3a-app row), `PROJECT.md` (layout: `apps/mobile/src/sync`, `apps/api/internal/folders`; config `JWT_SIGNING_KEY`), `apps/api/README.md` (new env, `reset-password --email`)

- [ ] **Step 1: Run on the emulator and the user's phone** against `pnpm api:up` on the PC: sign in, create on one and see it on the other, airplane mode on one then back, sign out everywhere, change password, notices, sign-out wipe; Vietnamese typing with Telex on the phone if the user is present.
- [ ] **Step 2: Write** the records; **Step 3: Run** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm secret-scan`, `pnpm api:fmt-check`, `pnpm api:vet`, `pnpm api:test`, integration, `pnpm sync:e2e`, `pnpm api:tls-check` — all clean.
