# Requirements: p3a-api (ROADMAP phase P3a-api, API track)
Scope: feature, risky track. Source: ROADMAP.md row P3a-api; project-plan `03-plan.md` v5 (row P3a) and `04-design.md` v5 ("Backend and database"); `01-requirements.md` v7 of the project run. Version 3 (v2 after clarify; v3: AR6.AC1 and AR6.AC3 reworded in the design round). Gates are off, so this file is auto-approved; questions only the user can answer are listed under Open questions and go to clarify.

## Goal
Build the server half of P3a: a Go + Gin + PostgreSQL service, run with Docker locally, that gives one user a safe account and many-device sync of notes (metadata by change log, text by Yjs update log and a live socket), with soft delete and restore, in-app notices and a minimum app version. The API contract is written first and is client-agnostic, so the mobile app now and a web app later use the same API. It replaces the throwaway P1 dev server. The app side (sign-in screens, sync engine, outbox) is P3a-app, not this run.

## Context
- Greenfield server: nothing exists except the P1 throwaway Node dev server (`apps/server`: no auth, memory only, deleted in this phase).
- Stack decided by the user: Go, Gin, PostgreSQL, Docker (`docker compose`) first; Go 1.26.4 and Docker 29.4.1 are installed on the PC. Hosting is decided later (P3b); a free option is the aim.
- Architecture is fixed by `04-design.md` v5: note body = one Yjs document per note (stored by the server as an append-only update log, relayed without parsing); metadata server-authoritative in Postgres; one global commit-order-safe change log; one permission module that every path uses. Teams, invitations and sharing come later (P3b, P4), so in this phase only the owner can see a note.
- P1 produced the sync message shape (state-vector and update exchange over WebSocket, base64 payloads) that the Go gateway must be able to speak.
- Library names are proposals for design; this file states needs only.

## Personas
| ID | Persona | Wants |
|----|---------|-------|
| PE2 | Signed-in user | Own notes safe on the server and the same on all my devices; delete is undoable |
| PE5 | Client app (sync engine) | A predictable, versioned API and socket; no lost edits when interrupted or offline |
| PE6 | Operator | Start the server locally with one command, create the first account, see health, keep secrets out of the repo |
| PE7 | Future web client developer | Use the same API from a browser without special cases |
| PE8 | Unauthenticated caller or attacker | (Edge actor) Should learn and change nothing |

## Business rules (from the project run; the ones this phase must enforce)
| ID | Rule in this phase |
|----|--------------------|
| BR1 | There is no open sign-up. In this phase the only way to get an account is the operator bootstrap (invitations arrive in P3b). |
| BR2 | A note is readable and editable only by its owner, on every path (API, change log, live socket). Deny by default. |
| BR4 | A deleted note is restorable by the owner for 30 days, then purged. "Delete now" purges at once, including the Yjs data. |
| BR5 | An edit to a deleted note never revives it. It is saved as a recovered copy owned by the editor, and the owner gets an in-app notice. |
| BR7 | Concurrent edits to note text never lose text. For metadata (title, folder, tags) the last write in server order wins, with server-assigned versions. |
| BR11 | Traffic is encrypted in transit and data at rest on the server. No secret is in the repository; env var names only. |
| BR12 | Notes made before sign-in are uploaded only after the user's consent. The server side: it accepts such an upload as ordinary creates, and returns a conflict for an id owned by someone else. (The consent prompt itself is P3a-app.) |
| BR13 | An app older than the server's minimum version must update before using the network. This never blocks local notes (a client rule); the server answers old clients with a clear "upgrade required". |

## Requirements and acceptance criteria
Phase requirement ids are `AR#`; the project requirement or criterion each serves is named in brackets.

### AR1. Contract-first, client-agnostic API
- AR1.AC1: An OpenAPI document (version 1 of the API, paths under `/v1`) and a written spec of the socket messages exist in the repository and are the source of truth; each endpoint in the code appears in the document. (check: a test compares the router's routes with the document)
- AR1.AC2: A TypeScript types file for the app is generated from the contract, and a contract test fails when the server answers with a shape that differs from the document. (test) [RI18]
- AR1.AC3: Authentication uses a bearer token in the `Authorization` header; the socket sends its token in its first message, never in the URL. (test)
- AR1.AC4: Cross-origin browser calls are allowed only from origins in an env-var allow-list, which is empty by default; a preflight from an unlisted origin is refused and from a listed origin is accepted. (test)
- AR1.AC5: Every error uses one typed shape (code, message, no stack trace, no note content); list endpoints use one pagination style. (test)

### AR2. Local run, foundation and clean-up
- AR2.AC1: From a fresh checkout, `docker compose up` starts Postgres and the server, applies migrations, and a health endpoint answers ready only when the database is reachable. (command)
- AR2.AC2: Documented commands run Go format check, vet, unit tests and the integration tests against a throwaway Postgres container; CI configuration runs them plus the existing secret scan. (command; CI itself unproven without a repository)
- AR2.AC3: `.env.example` lists variable names only; no `.env` or secret value is committed; the secret scan passes. (check)
- AR2.AC4: The P1 throwaway Node dev server (`apps/server`) is removed and nothing in the workspace still depends on it; the P1 editor/sync code still builds. (check)
- AR2.AC5: Migrations are versioned SQL files; a migration that has been applied is never edited (a test or check detects a changed applied file). (test)

### AR3. Accounts and sessions [R5.AC1 first half, BR1]
- AR3.AC1: There is no sign-up endpoint. The operator creates the first account through a documented one-time bootstrap step, and a second bootstrap attempt on a non-empty system is refused. (test)
- AR3.AC2: A user signs in with credentials and gets a session token; wrong credentials give one generic error; repeated failures are rate-limited. (test)
- AR3.AC3: Passwords are stored only as a slow salted hash; session tokens are stored hashed; sign-out ends one session and "sign out everywhere" ends all of them, and an ended token is rejected at once on the API and on an open socket. (test)
- AR3.AC4: Every endpoint except health, sign-in, the OAuth callbacks and the contract document rejects an unauthenticated call. (test over every route)
- AR3.AC5: An account has a unique email and an optional unique username; either can be used with the password to sign in, and wrong credentials give the same generic error for both. (test) [clarified]
- AR3.AC6: Sign-in with Google (OpenID Connect, authorization code with PKCE so it works from the mobile app and from a browser) succeeds only when the Google identity is linked to an existing account: either linked by the signed-in user, or the provider's verified email equals an existing account's email. An unknown Google identity is refused and creates no account, no session and no data. (test with a fake provider) [clarified, BR1]
- AR3.AC7: A signed-in user can link and unlink a Google identity; an account that would be left with no way to sign in cannot unlink its last method. OAuth tokens from the provider are not stored beyond what sign-in needs, and the provider's client secret comes only from an env var. (test) [clarified]

### AR4. Permission module [BR2, R5 foundation]
- AR4.AC1: One permission module decides every read and write of a note, its change-log rows, its Yjs data and its notices; handlers and the socket call it and contain no separate checks. (review plus test)
- AR4.AC2: Deny by default: user B cannot read, change, delete, restore, or subscribe to user A's note by id, by change log, or by socket, and the reply does not reveal whether the note exists. (test per path)
- AR4.AC3: A path added without a permission check fails a test (for example a route-list test that requires each route to declare its permission). (test)

### AR5. Metadata sync [R2.AC1 server part, R2.AC3, BR7]
- AR5.AC1: Notes have client-generated UUIDs, a title, folder and tags, a server-assigned version, and a deleted flag. Create, update and delete calls carry an idempotency key; replaying the same key changes nothing and returns the same answer. (test)
- AR5.AC2: Every committed change appends one row to a single global change log; a client polls with a cursor and receives rows in commit order, and a concurrent-commit test shows no row is skipped by a cursor. (concurrency test) [RI7]
- AR5.AC3: Two updates to the same title from two devices: the later in server order wins, both get consistent versions, and a stale update returns the current version so the client can show the result. (test)
- AR5.AC4: A note created on device A is visible to device B's next poll; with 5 simulated devices of one account creating and editing at once, every device ends with the same set of notes and no change is lost. (scripted test) [R2.AC2]
- AR5.AC5: Measured: the time from a committed change to the moment a polling client can see it, with a polling interval of a few seconds, stays under 5 s in the scripted test; the numbers are recorded. (measurement) [R2.AC1 gate]
- AR5.AC6: Deleting a note on one device appears as a tombstone in the change log for the other devices. (test) [R2.AC3]

### AR6. Body sync: Yjs update log and live socket [R3.AC2, R3.AC3, BR7, RI8, RI17]
- AR6.AC1: The server stores each note's Yjs updates as an append-only log in Postgres and relays updates between that note's connected sockets with their bytes unchanged: the relay never changes or interprets content, and a decode check rejects a malformed update before it is stored. (test) [reworded 2026-11-04 by user decision]
- AR6.AC2: A client connecting with its state sends it and receives everything it lacks; an offline client that reconnects and pushes its updates converges with another client that edited the same note, with both edits present (two-client harness with a fake network). (test) [R3.AC3]
- AR6.AC3: The socket authenticates in its first message, checks permission on connect and on every batch, and closes the socket at once when the session ends; when access to one note is lost (in this phase: the note is deleted) the server tells the client, stops following that note and refuses further updates for it, without closing the socket. (test) [reworded 2026-11-04 by user decision]
- AR6.AC4: Size and rate limits apply to messages and per-note document size; an oversized or malformed message closes that socket with a clear code and does not crash the server or disturb other sockets (the P1 dev-server crash must not recur). (test)
- AR6.AC5: A decision on the Yjs compaction helper (merge many updates into one snapshot, and extract plain text) is made from a measured spike with results recorded; compaction runs without losing any update (a test applies the compacted state and compares). Only a Go-side solution is allowed (user decision: no Node helper process). If no Go-side helper passes, the run stops and asks the user (RI17 fallback). (measurement and test) [clarified]
- AR6.AC6: A reconnect storm (the same 5 devices reconnecting at once) does not lose or duplicate content. (scripted test)

### AR7. Delete, restore and purge [R7.AC1, AC4, AC5, BR4, BR5]
- AR7.AC1: Soft delete keeps the note and its Yjs data for 30 days; only the owner can restore it, and restore returns the note with its text intact. (test)
- AR7.AC2: After 30 days a purge job removes the note, its Yjs log and its change-log history of content; restore after that fails with an explanation. (test with a controllable clock)
- AR7.AC3: "Delete now" purges immediately and irreversibly. (test)
- AR7.AC4: An edit (metadata or Yjs update) pushed to a deleted note from a device is not applied to it; the server returns a recovered copy owned by the editor and creates a notice for the owner; the deleted note stays deleted. The order of checks is permission, then deleted, then purged. (test) [BR5]
- AR7.AC5: A note id created by a guest-space upload that already exists under another account returns a conflict and exposes nothing about it. (test) [BR12]

### AR8. Notices and minimum version [R3.AC5 server part, BR13]
- AR8.AC1: In-app notices are stored per user and fetched by the client (at sync or app open); no push. A notice can be marked read. (test)
- AR8.AC2: The server has an operator-set minimum app version; a request from an older client gets a typed "upgrade required" answer on network endpoints, while health and the contract stay reachable. (test)

### AR9. Safety, operations and evidence [R7.AC2, BR11]
- AR9.AC1: Logs are structured and contain no note content, tokens or passwords (a test asserts a sample request leaves none in the log output). (test)
- AR9.AC2: Secrets come only from environment variables; startup fails with a clear message when a required one is missing. (test)
- AR9.AC3: The server shuts down cleanly (finishes in-flight requests, closes sockets) and a kill in the middle of a write leaves the database consistent (transactions). (test)
- AR9.AC4: TLS evidence: the server is run behind a TLS-terminating proxy in the Docker setup and a test confirms plain HTTP is refused or redirected there; the hosting-level encryption-at-rest setting is recorded as pending for the host chosen in P3b (see Open questions). (check)

## Stories (API-level scenarios; reuse project story ids and add three)
| Story | As / I want / so that | AR | BR | Scenarios (Given / When / Then) | AC |
|-------|----------------------|----|----|--------------------------------|----|
| US4 | PE2 see my notes on all my devices | AR5, AR6 | BR7 | Edit on A, B polls: sees it. 5 devices at once: no loss. Slow or failing network: client retries with the same idempotency key, no duplicate. Delete on A: tombstone on B. | AR5.AC1-AC6, AR6.AC6 |
| US5 | PE2 edit on two offline devices | AR6 | BR7 | Both edit one note offline, reconnect: both edits present. Both rename it: later in server order wins and the stale client is told. | AR5.AC3, AR6.AC2 |
| US13 | PE2 delete and recover notes | AR7 | BR4, BR5 | Delete then restore in 30 days: text intact. After 30 days: refused with explanation. Delete now: gone. Another device edits the deleted note: recovered copy and a notice. | AR7.AC1-AC4 |
| US18 | PE5 keep data consistent when interrupted | AR9, AR7 | BR12 | Server killed mid-write: no half-written note. Guest upload of an id owned by someone else: conflict. | AR9.AC3, AR7.AC5 |
| US19 | PE6 run the server safely | AR2, AR3, AR9 | BR1, BR11 | `docker compose up` works; first account bootstrap works once; no secret in repo; TLS check; secret missing: clear failure. | AR2.AC1, AR2.AC3, AR3.AC1, AR9.AC2, AR9.AC4 |
| US23 | PE7 call the API from a browser | AR1 | none | Listed origin: preflight accepted and bearer token works. Unlisted origin: refused. Types file matches the contract. | AR1.AC1-AC4 |
| US24 | PE8 try to read or change what is not mine | AR3, AR4 | BR1, BR2 | No token: rejected on every route. Another user's note id: denied, indistinguishable from missing. Ended session: rejected at once, socket closed. | AR3.AC4, AR4.AC1-AC3, AR3.AC3 |
| US25 | PE5 stay compatible, so old apps are told to update | AR8 | BR13 | Old app version: typed upgrade-required on network calls; health still works. | AR8.AC2 |

## Coverage
Persona by use case: PE2: US4, US5, US13 (create, change, delete, recover); PE5: US4, US5, US18, US25; PE6: US19; PE7: US23; PE8: US24. Gaps (reason): sharing, revoke, teams and invitations are out of this phase (P3b, P4); live presence is P5; attachments are P6.
Business rule by story: BR1: US19, US24. BR2: US24. BR4, BR5: US13. BR7: US4, US5. BR11: US19. BR12: US18. BR13: US25. No rule is without a story.

## Constraints
- Must stay consistent with `04-design.md` v5 and its Decisions table; a conflict stops the run and goes to clarify.
- Protected areas (PROJECT.md): the auth package, the permission module, applied migrations (never edit, add new ones), `.env*` files (never read or commit), the shared CRDT schema (versioned).
- Risk signals hit: auth, migrations, deletion and purge, sync/CRDT, secrets, Dockerfiles, public API contract. Track is risky: critique at plan and design and independent review at build and verify are mandatory.
- Server code is Go only; no Node process in the Docker setup (user decision 2026-11-04). Auth uses a Go auth library (user decision), chosen in design.
- Language and tools: Go (1.26), Gin, PostgreSQL, Docker; queries and migrations as decided in design (PROJECT.md proposes pgx, sqlc and SQL migrations). A new library must be named in design.
- No real user data in tests; tests use throwaway databases. About 10 users total: scale beyond that is not a goal.
- No git repository exists: commits are off, CI stays unproven.
- Cost: nothing in this phase may need a paid service.

## Non-goals
- Teams, invitations, account and team limits (P3b); sharing and revoke (P4); presence and the 2 s co-edit gate (P5); attachments (P6); AI (P8); production hosting, backups and the restore drill (P3b, P9).
- Any mobile app work: sign-in screens, sync engine, outbox, adoption prompt, sign-out wipe (P3a-app). The editor spike code is left as it is, except that it must still build once the Node dev server is gone.
- The web app itself.
- Push notifications; end-to-end encryption.

## Assumptions
- A1 [assumed]: There is no password reset by email in this phase (no email service exists); the operator resets a password by CLI. Passkeys, Apple and GitHub sign-in are out of scope.
- A2 [assumed]: The "first account" is created by a CLI subcommand of the server binary (or a one-time env-guarded step), not by an HTTP endpoint.
- A3 [assumed]: One server instance; no horizontal scaling and no Redis in this phase.
- A4 [assumed]: Local Docker evidence for TLS is a reverse proxy in the compose file; true certificate handling is decided with the host in P3b.
- A5 [assumed]: The 5 s sync target is measured with polling clients of a few seconds interval, and the 5-device test uses scripted clients, since the real app client arrives in P3a-app.
- A6 [assumed]: OAuth is tested with a fake provider; a real Google client id and secret are not needed to pass the phase, and no real credentials are used or stored in the repository.

## Clarifications (2026-11-04)
- Auth approach (was OQ1): a Go auth library, not a custom layer. The library is chosen in design; it must support email/username + password and Google OIDC with PKCE, and work with a bearer token for app and browser. -> AR3, Constraints
- Yjs helper fallback (was OQ2): no Node helper process; Go only. If the Go-side spike fails the run stops and asks. -> AR6.AC5, Constraints
- Encryption at rest (was OQ3): recorded as pending until the P3b host choice; TLS shown now. -> AR9.AC4
- Sign-in (was OQ4): users can sign in with email or username plus password, and with Google. OAuth only links to an existing account (no open sign-up, BR1 and R5.AC1 unchanged); provider: Google only. -> AR3.AC5-AC7
- P1 dev server (was OQ5): deleted at the start of this phase; the editor demo keeps working offline. -> AR2.AC4
- Design round (2026-11-04): (1) if Authboss's OAuth2 module cannot do PKCE or refuse user creation, Google sign-in may use `x/oauth2` + `go-oidc` directly while Authboss keeps passwords (pre-approved); (2) validate each Yjs update on append (decode check, bytes relayed unchanged) -> AR6.AC1 reworded; (3) session end closes the socket, losing one note only unfollows it -> AR6.AC3 reworded.

## Open questions
- None.

## Deferred
- Hosting provider, backups, restore drill: P3b.
- OS speech, voice: P7.
