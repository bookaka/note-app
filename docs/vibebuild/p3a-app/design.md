# P3a-app design: sign-in and sync against the real API

Status: draft for the user's approval (2026-11-15). Inputs: ROADMAP P3a-app row; project-plan
01-requirements v7 (R2, R3.AC2/AC3/AC5, R5.AC1, R7.AC1-AC6) and 03-plan (P3a); p3a-api/04-design.md,
`apps/api/api/openapi.yaml`, `apps/api/api/live-protocol.md`, p3a-api/06-verification.md (follow-ups);
p2-local-notes/design.md and the P2 store in `apps/mobile/src/store`.

## Intent
One person, several devices, one account: what they write on one phone shows up on the others,
offline edits are never lost, and the team can start using the app against a server. P2 made the app
work alone; P3a-api built the server; this phase joins them.

## Decisions taken with the user (2026-11-15)
- Folders sync as **records of their own**: the server gets a folders API (not a path string in the
  note's existing `folder` field).
- Sign-in is **email plus password only** (the server stops accepting a username). Google sign-in,
  linking and its confirmation step move to a later phase.
- Sessions move to **JWT access tokens plus rotating refresh tokens**, and every request still
  checks that its session is alive, so "sign out everywhere" and a password change take effect at
  once (user's choice 1 of 2; the other was signature-only checks with up to 15 minutes of delay).
- The app gets **sign out on every device** and **change password**; a password change ends the
  sessions on every other device.
- The sync engine **drains the P2 outbox** (approach 1), instead of diffing local state against a
  shadow copy (approach 2).

- **Time:** every stored and transmitted time is UTC (server RFC 3339 with `Z`, app UTC
  milliseconds); conversion to the device's time zone happens only for display; ordering never uses
  the device clock; the app estimates its clock offset from the server's `Date` header for token
  expiry (user rule, 2026-11-15).

## Goals
- Sign in with email and password; stay signed in as long as the app is opened at least once every
  90 days (refresh token in the phone's secure storage); sign out on this device or on every device;
  change the password (which signs out every other device).
- Notes, folders, tags, trash state and bodies sync both ways; a change on device A shows on device B
  within 5 s while both are online (R2.AC1); 5 devices on one account lose nothing (R2.AC2);
  deletes sync (R2.AC3).
- Offline edits upload on reconnect (R3.AC2); two devices editing one note offline merge with no lost
  text (R3.AC3); for title, tags and folder the last write in server order wins and the device shows
  the result.
- Notes made before sign-in upload only after the user agrees; sign-out removes that account's data
  from the device (R7.AC6). A kill during sync never corrupts the store (R7.AC3).
- Server notices (recovered copy, R7.AC5) show in the app; restore within 30 days and delete now work
  through the server (R7.AC1, R7.AC4).
- A required app update shows a prompt but never blocks local notes or unsent edits (R3.AC5).

## Non-goals
Google sign-in and linking; teams, invitations, sharing (P3b, P4); presence and the 2 s live gate
(P5); attachments (P6); a hosted server, encryption at rest and EAS builds (P3b host). The app is
tested against the server running on the PC (docker compose).

## Anti-goals (a failure even if it "works")
- Any path where an edit made offline, or an edit racing a sync, disappears.
- A sign-out that leaves the account's notes readable on the device, or a guest note uploaded without
  the user saying yes.
- Sync that blocks typing, or a server error that makes local notes unreadable.
- Folder access that bypasses the permission module.

## Constraints
- Protected areas (PROJECT.md): the **permission module** gains folder checks (every folder path goes
  through it); **migrations** are only added (0010+), never edited; the **auth package** changes
  (JWT sessions, refresh, email-only sign-in, change password) with the user's approval of
  2026-11-15, and keeps its existing guarantees (no sign-up route, throttling, hashed secrets only,
  no token in a URL or log); `packages/shared` CRDT schema is not changed (`api.generated.ts` is regenerated from the OpenAPI file).
- Sync and offline-queue code must have tests, including two-device conflicts (PROJECT.md).
- No commits (working agreement). Secrets only from env; throwaway local passwords only in the
  scratchpad.
- Release builds talk HTTPS only; plain HTTP is allowed only in development builds, for the PC server.

## Approaches considered
1. **Drain the outbox (chosen).** Every local change already writes an outbox row in the same
   transaction (P2). The engine sends rows in order with their idempotency keys, merges not-yet-sent
   rows of the same entity, pushes pending body rows, and pulls the change feed. Uses what P2 built;
   each change is sent once; a retry is safe. Risk: a change P2 forgot to record is never sent, so
   tests must cover every kind of change.
2. **Diff against a shadow copy.** Keep the last synced state and send differences. Never misses a
   change, but doubles storage, cannot tell delete from move from restore (trash branches suffer),
   and throws away the P2 outbox.
3. **Everything over the live socket.** Rejected: the socket only carries note bodies.

## Server part (apps/api)

### Sessions and sign-in (built first, before sync)
- **Sign-in** `POST /v1/auth/login {email, password}`: the identifier must be an email; a username,
  like any wrong pair, gets the same 401 and counts toward the throttle (unchanged rules: per
  email+address and per address, 15-minute window, same answer whether the account exists). The
  `username` column stays in the database (applied migrations are not edited) and is no longer used
  to sign in; `api admin reset-password` takes `--email`.
- **Answer:** `{access_token, access_expires_at, refresh_token, refresh_expires_at, user}`.
- **Access token:** a JWT (HS256, `golang-jwt/jwt/v5`), 15 minutes, claims `sub` (user id), `sid`
  (session id), `iat`, `exp`, `iss`. Signed with `JWT_SIGNING_KEY` from the environment (at least 32
  random bytes; the server refuses to start without it; never in the repo or a log). Every request
  checks the signature, the expiry **and that session `sid` is alive** (a small in-memory cache of
  session state, invalidated by the existing revoke notification channel, so another process's
  revoke is seen at once). A dead session answers 401 like any bad token.
- **Refresh token:** 32 random bytes, prefix `nr_`, only its SHA-256 stored. Valid for 90 days from
  its last use (sliding); the session row also keeps an absolute cap of 365 days (my call, so a
  stolen phone that keeps refreshing cannot stay in forever).
- **Refresh** `POST /v1/auth/refresh {refresh_token}`: returns a new access and refresh token and
  retires the old refresh token (rotation). The same old token sent again within 30 s returns the
  same new pair (a lost answer does not sign the user out); after 30 s, reuse of a retired token is
  treated as theft and **ends the whole session**. Refresh is throttled per address.
- **Sign out** `POST /v1/auth/logout` ends this session; **sign out everywhere**
  `POST /v1/auth/logout-all` ends every session of the user (both exist today and keep closing live
  sockets at once).
- **Change password** `POST /v1/auth/password {current_password, new_password}` (new, signed in):
  checks the current password (throttled like sign-in), enforces at least 12 bytes, stores the new
  bcrypt hash, ends **every other** session of the user in the same transaction and answers new
  tokens for this device (my call: the device that made the change stays signed in). Operator
  `reset-password` still ends every session.
- Migration: a new `sessions`-related table or columns for refresh token hashes, the retired-token
  grace window and the absolute cap; old opaque `ns_` tokens stop working (users sign in again once;
  there are no real users yet).
- The live socket's `auth` frame takes the access token; a socket stays open until its session ends
  (close 4002), not when the 15-minute token expires.

### Data (new migrations)
- `folders(id uuid pk, owner_id fk, parent_id uuid null fk folders, name text, version bigint,
  deleted_at, purge_after, purged_at, deleted_with uuid null, created_at, updated_at)`. Checks: name
  1-200 characters, the same delete/purge pairing rules as notes.
- `notes.folder_id uuid null fk folders` and `notes.deleted_with uuid null`. The old `folder text`
  column stays (applied migrations are not edited) and is always empty from now on.
- `change_log` gains `entity` (`note` | `folder`, default `note`) and `folder_id uuid null`; for a
  folder row `note_id` is null (column made nullable in the new migration), with a check that exactly
  one of the two ids is set.

### Behaviour
- Folders mirror notes: client-chosen uuid on create (409 `id_unavailable` if taken by anyone),
  `PATCH {base_version, name?, parent_id?}` (last write in server order wins, answer
  `{folder, superseded}`), soft delete, restore within 30 days, delete now, the purge job, idempotency
  keys, every change through `appendChange`, owner-only through the permission module.
- **Delete and restore stay per item.** The app already records one outbox row per folder and note of
  a trashed branch. A delete request carries an optional `deleted_with` (the top folder of the
  branch); the server stores it and returns it in the feed, so other devices show the branch as one
  trash item. Restore is per item too; the app sends the rows of a branch restore together.
- **Cycles:** moving a folder under itself or its own subfolder is refused (409 `folder_cycle`); the
  check runs under a per-owner lock, so two devices moving at once cannot build a cycle.
- **Folder in the trash:** creating or moving a note or folder into a binned or missing folder is
  refused (409 `folder_unavailable`).
- **Purging a folder** sets `folder_id`/`parent_id` to null on notes and folders that were not purged
  with it (binned on their own), with a change row for each, so no row points at a purged folder.
- Notes: `NoteCreate`/`NotePatch` take `folder_id` (and stop taking `folder`); `Note` returns
  `folder_id` and `deleted_with`. `GET /v1/folders?after=` lists live folders (first sync).
- Change feed rows: `{seq, entity, kind, note_id?, folder_id?, version, note?|folder?}`.

## App part (apps/mobile)

### Sign-in and session
- Sign-in screen: server address (development builds only; release builds use the address built
  into the app), email (checked for an email shape before sending), password. Errors map to catalog
  messages (wrong email or password, rate limited, server unreachable, update required).
- Refresh token and user id in `expo-secure-store`; the access token only in memory. The client
  refreshes when the access token has less than 1 minute left, and on a 401 refreshes once and
  repeats the request once. Two requests needing a refresh at the same moment share one refresh call.
  The active space is `user:<id>`.
- When refresh fails (session ended by sign-out everywhere, a password change on another device, an
  operator reset, a disabled account, reuse detection, or 90 days unused): sync pauses, local data
  stays, and the user is asked to sign in again with the same email (signing in with another account
  first follows the sign-out rules below).
- Settings: "Change password" (current and new password, twice) and "Sign out on every device"
  (with a confirmation); both in both languages.
- Sign-out: `POST /v1/auth/logout`, then delete everything of that space (notes, folders, bodies,
  text, search rows, outbox, sync state) in one transaction, then the token. If unsent changes exist,
  the user is warned first ("N changes not sent yet") and can sync first or sign out anyway.

### Guest notes (R7.AC6)
After the first sign-in, if the guest space has notes or folders, a dialog asks "Upload N notes to
this account?". Yes: in one transaction the guest rows move into the account space (their outbox rows
too), so the normal drain creates them on the server. No: they stay in the guest space, hidden while
signed in, shown again after sign-out; Settings offers "Upload notes made before sign-in" later.
(My call: declining keeps them instead of deleting them.)

### Local schema v2 (added, v1 is not edited)
- `outbox.attempted_at` (a row that was sent at least once is never merged again, so a retry repeats
  exactly the same request with the same idempotency key).
- `sync_state(space pk, cursor, last_pull_at, last_error)`.
- `note_bodies.server_head` is not needed: bodies pulled from the server are stored with
  `pending = 0`.

### Sync engine (platform-free, injected `fetch` and clock; tested in Node)
One loop per signed-in space; one pass = push, then pull, then notices.
- **Push metadata:** take outbox rows in id order. Before sending, merge not-yet-attempted rows of the
  same entity (several title edits become one PATCH with the latest values; create + edits become one
  create; create + delete of a never-sent note send nothing). Map ops to requests: create → POST,
  update/move → PATCH with `base_version` = the entity's local version, delete → DELETE with
  `deleted_with`, restore → POST restore, purge → DELETE permanent. On success: store the server's
  version and fields, delete the row. On `superseded`: take the server's fields. On a refusal that a
  retry cannot fix (404, 409 `folder_cycle`/`folder_unavailable`, 410): drop the row, re-read the
  entity from the server and apply it, and record a sync warning the user can see in Settings
  (my call). Network errors and 5xx/429: stop the pass, back off (1 s doubling to 60 s, with jitter).
- **Push bodies:** for each note without unsent metadata creates, send `pending = 1` body rows oldest
  first with `POST /v1/notes/{id}/updates` (or over the socket when the note is open), then set
  `pending = 0`. A `rejected: deleted` answer means the server made a recovered copy; the copy arrives
  through the feed and a notice explains it.
- **Pull:** `GET /v1/changes?cursor=` until `has_more` is false. For each row, if the entity has no
  unsent outbox row and the row's version is newer than the local one, apply the embedded note or
  folder (upsert, tombstone with `deleted_with`, purged → remove). A body append also bumps the note's
  version and the feed does not say which part changed, so every newer note upsert queues
  `GET /v1/notes/{id}/doc` (skipped while that note is open on the socket); the answer is stored as a
  body row with `pending = 0` (Yjs merges it with local edits). Doc fetches run after the metadata
  rows, a few at a time, and are retried on the next pass if they fail. The cursor is saved in the same transaction as the rows it covers, so a kill never
  skips or double-applies a change. First sync on a device = pull from cursor 0.
- **Pending local change vs incoming change:** a local unsent change always wins until it is sent;
  then the server's answer is the truth (last write in server order wins, R3 user story).
- **When it runs:** on sign-in, on app foreground, every 3 s while the app is in the foreground and
  online, and 1 s after a local change; never in the background (P5 handles suspension).
- **Kill safety:** every step that changes local data is one transaction (apply + cursor, sent row
  deleted + version stored); a request whose answer was lost is repeated with the same key.

### Open note (live socket)
While a note is open and the app is online, one socket (`/v1/live`) follows it: local edits go as
`update` frames (and are marked sent on `ack`), other devices' updates arrive and are applied through
DocHost to the editor. Close 4006: retry after a random growing wait (0.5 s doubling to 30 s); 4426:
show the update prompt; 4002: session ended. The P1 `sync-client.ts` protocol is replaced.

### Notices, restore, delete now, update prompt
- Notices: fetched after each pull, a badge on the drawer and a list screen; tapping marks read.
- Trash restore and "delete forever" go through the outbox like every other change.
- 426 / 4426: a banner "Update the app to keep syncing"; sync pauses; reading and editing stay
  available.

### Sync status in the UI
A small status line in the drawer: "Synced", "Syncing", "Offline, N changes waiting",
"Sign in again", "Update needed". All strings in both catalogs.

## Testing and evidence
- Go auth tests: email-only sign-in (a username is refused like a wrong password), JWT signature,
  expiry, wrong key and `alg` tampering refused, a revoked session refused at once (also when revoked
  by another process), refresh rotation, the 30 s grace, reuse ending the session, the 90-day sliding
  and 365-day caps (injected clock), change password ending every other session and keeping this
  one, logout-all closing sockets, no token in logs.
- Go: unit and integration tests for folders (create, patch, cycle under concurrency, trash, restore,
  purge with survivors, idempotency, permission denials, feed rows) next to the existing ones.
- App unit tests for outbox merging, request mapping, apply rules, cursor and kill safety (fault
  injection through the `Db` wrapper), with a fake server.
- **Two-device tests against the real server:** a Node test suite starts the API on a throwaway
  Postgres and runs two (and five) app stores with the real sync engine: edit/delete propagation with
  measured time (R2.AC1, AC3), 5 devices (R2.AC2), offline edits on both sides then reconnect
  (R3.AC2, AC3), rename race (last write wins, both devices end equal), folder move race (no cycle),
  guest upload consent, sign-out wipe, kill between steps (R7.AC3), required update (R3.AC5).
- Emulator and phone checks (manual-checks.md): sign-in, two devices (emulator and phone) on the PC
  server, airplane mode on one then reconnect, notices, sign-out.
- TLS: release builds refuse `http://` (test); the server's `api:tls-check` stays the TLS evidence;
  encryption at rest stays pending until the P3b host (as recorded in P3a-api).

## Left to the builder
Exact table and column names beyond the above, the OpenAPI shapes for folders, the polling and
backoff constants within the stated bounds, screen layouts (follow P2's style), file split in
`src/sync/`.

## Risks
- Auth rework in a protected area: the existing auth tests stay and must pass; new tests listed
  above; the session check on every request keeps revocation instant.
- Outbox gaps (a change P2 never recorded): covered by a test per store write that checks its outbox
  row and its server effect.
- Two sync paths for bodies (REST and socket) drifting: both use the same server service; the app
  marks a body row sent only on `ack` or a 200, and Yjs ignores duplicates.
- Telex on a real phone is still untested (from P1/P2); the phone check in this phase tries it.
- The PC server address in Expo Go changes with the network; development builds keep it editable.
