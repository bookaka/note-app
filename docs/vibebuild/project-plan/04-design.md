# Architecture design: note (whole project)
Inputs: 01-requirements.md v7, 02-options.md v3 (Option B Hybrid; T-A per-note sharing), 03-plan.md v5, PROJECT.md. Version 5: server stack set by the user to Go + PostgreSQL, run in Docker locally first (see "Backend and database"); version 4 was after critique of v3. Greenfield: nothing in the codebase to read. Library names are proposals. Phase runs design their own detail (columns, API paths, files, numbers already in the requirements) and must stay consistent with this document. Phase map: see 03-plan.md.

## Overview
```
 Mobile app (Expo, TypeScript)                    Server (Go, in Docker)
 UI + i18n (vi, en) | Editor <-> Yjs doc          API + sync | Auth (library) | Notices | Audit log
 Local store (SQLite): notes, outbox, search,     Permission module (the only gate: API, live sync,
   Yjs state, guest space                           files, AI)    | Live sync gateway (Yjs, WebSocket)
 Sync engine | Voice | AI client                  AI service      | Attachment service
        |  HTTPS: poll change log, push outbox            |
        +------- WebSocket: Yjs updates --------+         +--> Postgres (data, Yjs, change log)
                                                          +--> Object storage (attachments)
```
Principle: the note body is a Yjs document; everything else is server-authoritative data. Every server read or write passes the permission module. The app runs from its local store; the network only adds sync, live editing, attachments and AI.

## Components
| Component | Responsibility |
|-----------|----------------|
| App: UI, i18n | Screens, Vietnamese and English |
| App: editor | Rich text on a Yjs doc (web-view editor likely; P1 go/no-go) |
| App: local store | SQLite: notes, folders/tags, tombstones, outbox, full-text index, Yjs state, attachment cache, guest space |
| App: sync engine | Outbox push, change-log polling, background and live body sync, removal handling, id reconcile |
| App: voice, AI client | Platform dictation and commands; AI requests |
| Server: auth | Library-based, invite-only; reset, session revocation and sign-out-everywhere from the library (confirmed in P3a) |
| Server: permission module | One check used by API, live sync, files and AI; owner-only at first |
| Server: sync and live gateway | Change log, body sync, WebSocket (token sent in the first message, never in the URL), compaction, size and rate limits |
| Server: limits and teams | Account limit, team limit, memberships, invitations, all checked atomically |
| Server: notices, audit log | In-app notices; small append-only audit log of revokes, purges and invite use, written outside the database, with a replay script (not a service) |
| Server: attachments, AI | Policy-checked uploads and downloads; AI over readable notes |
| Shared package | TypeScript types and Yjs schema for the app (versioned, protected). The server is Go, so the wire contract is written once as a schema (OpenAPI for HTTP, a documented message spec for the socket) and checked on both sides by contract tests |

## Backend and database (user decision: Go + PostgreSQL, Docker first)
- **Server:** Go, one service (modular monolith) with packages for auth, permission, teams and limits, change log, live gateway, attachments, notices, audit, AI. One instance (about 10 users).
- **HTTP framework (user decision):** Gin (`gin-gonic/gin`) for the HTTP API: routing, middleware for auth, the permission check, rate limits, request size limits and structured logging, and JSON binding with validation. The WebSocket gateway is a Gin route that upgrades the connection with a WebSocket library (`coder/websocket` or `gorilla/websocket`). Gin runs in release mode in Docker, and handlers stay thin: they call the permission module and service packages, so the rules do not depend on Gin.
- **Database:** PostgreSQL. Constraints and transactions enforce the account limit, the team limit, single-use invitations, and the commit-order-safe change log. Migrations are versioned SQL files (expand/contract) run by a migration tool (goose or golang-migrate, chosen in P3a); queries via `sqlc` (typed, no ORM) with `pgx`. Drizzle is no longer used.
- **Local run (first):** `docker compose` with two services, `db` (Postgres) and `server` (Go), plus a volume for data and an env file listing variable names only (`.env.example`; no values committed). Integration tests run against a throwaway Postgres container. Production hosting is decided in P3b (a free-tier option is the aim; TLS and encryption at rest are still required evidence).
- **Yjs on a Go server (the main risk, RI17):** the server stores each note's Yjs updates as an append-only log in Postgres and relays raw updates between sockets without parsing them. A reconnecting client is sent every update since the last compaction and Yjs ignores what it already has. Work that does need Yjs (compaction into one snapshot, and plain text for AI and search checks) goes through one small helper behind a Go interface. P3a decides the helper by a measured spike: (a) Yrs (Rust Yjs) compiled to WebAssembly and run inside Go with wazero (no cgo), or (b) a small Node helper process. Fallback if both fail: compaction done by a client that holds the full document, with server size caps.
- **Auth:** the Node-only library candidate (Better Auth) is no longer assumed. P3a chooses between a Go auth library and a thin custom layer on proven pieces (argon2id password hashing, signed opaque session tokens stored hashed, invite-only), with Expo support for the app side checked then. RI4 stays open.
- **Live gateway:** a Gin route upgraded to a WebSocket with `coder/websocket` or `gorilla/websocket`; token sent in the first message (never in the URL); permission checked on connect and per batch.
- **API-first, for more than one client (user decision):** the API also serves a future web app, so the Go server never depends on the mobile app. The OpenAPI document plus the socket message spec is the contract and is written before the handlers; the app uses types generated from it. Auth uses bearer tokens in the `Authorization` header (the socket sends its token in the first message), not app-only mechanisms, so a browser can use the same API. CORS is configured with an allow-list of origins from an env var (empty by default, so no browser origin is allowed until a web app exists). Errors, pagination and versioning (`/v1`) are uniform. The web app itself stays out of the first release; only the API must not block it.
- **Parallel build:** the API (P3a-api) starts after P1, next to the app's local-first phase (P2). The API is tested alone (integration tests on Postgres in Docker, and the two-client harness against the Yjs relay) and is first connected to the real app in P3a-app. Until then the app runs only against its local store.
- **Not changed:** the app, the editor, the local store, the change-log protocol, and all rules in "Key behavior".

## Entities and relationships (no columns)
- **User** belongs to many **Teams** through **Membership** (owner or member). A user creates at most 3 teams currently existing; the server has a global account limit that counts accounts only.
- **Invitation** belongs to a Team (single use, hashed, expiring).
- **Note** has one owner and one **Yjs document**. **Folders and tags** are per user.
- **Share** links a Note, a recipient and the **Team it came through**; only the owner creates or removes it.
- **Attachment** belongs to a Note. **Notice** belongs to a user (information only). **Change log** is one global, commit-order-safe sequence that every client polls. **AI usage** counts requests and tokens per user per day.

## Key behavior
- **Metadata sync:** outbox push with per-user idempotency keys; foreground polling of the change log every few seconds (tuned in P3a to meet 5 s); server-assigned versions; last write in server order wins for title, folder and tags. A new share, a revoke and a re-share each add a fresh change-log row, so the recipient's cursor never misses them.
- **Body sync:** background sync of all notes plus a live socket for open notes (transport in P3a; presence, reconnect and the 2 s gate in P5). Permission is checked on connect and per batch; one server instance; a socket closes when its session ends or access is revoked.
- **Order of checks for any write:** permission first, then deleted, then purged. An edit to a purged note, or one pushed after a revoke, is never dropped silently: the app keeps its copy and offers "save as a new note".
- **Delete:** soft delete for 30 days, owner-only restore, "delete now". A delete hides the note from recipients (they learn through the change log); a restore shows it again with its shares. Purge removes the note, Yjs data, attachments, shares and notices; backups keep purged content until they age out, and this is disclosed. An edit to a deleted note by anyone other than the owner becomes a recovered copy for the editor and a notice for the owner; the owner's own stale edit becomes their recovered copy without a notice. Deleted notes are excluded from AI.
- **Revoke and removal (TD1, BR16):** a share is valid only while its owner and recipient are both in the recorded team, so removing a member revokes shares in both directions through that team; the person removing sees the affected shares first; the owner can re-share through another common team. The server rejects at once and closes sockets. Removal reaches every device through the change log; at each full sync the app also compares its note ids with the server's accessible set and deletes the rest. So a device offline for months is cleaned at its next sync, and notices are only explanations. The wipe covers the local copy, Yjs state, search rows, attachment cache and queued edits; the user is told. Signed download links expire in minutes (a link issued just before a revoke can still work until then).
- **Team ownership (TD2, BR17):** promote and demote by owners; the last owner cannot leave or be removed until they transfer ownership or delete the team; deleting a team ends memberships and its shares and leaves every note with its owner. A team counts toward its creator's limit only while it exists. The operator can remove a user, which frees an account slot.
- **Accounts and limits:** operator bootstrap, invite-only. Accepting an invitation checks the account limit and consumes the invitation in one transaction (a failed accept leaves it valid); team creation checks the team limit the same way.
- **Pre-login notes:** guest space, offered to the account that signs in, uploaded only after consent (the server returns a conflict for an id owned by someone else); the store is partitioned per account; sign-out warns if unsynced edits exist and then wipes that account's data.
- **Notices:** in-app at next sync or app open; no push. **App version:** a server minimum forces updates before network use and never blocks local notes.
- **Search:** local full text with diacritics folded (ASCII normalization as fallback). **Voice:** platform recognizer, commands matched on the device. **Attachments:** upload policy enforces size server-side, MIME check, orphan cleanup, deletion on purge.
- **AI:** plain text is taken from the current Yjs state of readable notes only; notes are data, no tools, plain-text output, the app does not auto-load remote content from answers; consent names that other people's note text may be sent to a cloud service; provider retention checked in P8; caps are enforced atomically.

## Cross-cutting
Typed errors, visible sync state; structured logs without note content or tokens; TLS and encryption at rest recorded as evidence; secrets only as env var names; rate limits on auth and invitations; hashed, single-use invitations; Yjs schema versioned; expand/contract migrations. Tests: a two-client harness with a fake network, server integration tests on real Postgres, permission tests per path, concurrency tests for limits and the change-log cursor, measured gates in P3a and P5.

## Traceability
R1: UI, editor, store, attachments. R2/R3: sync engine, change log, outbox, min version (BR13), guest space (BR12). R4: live gateway. R5: auth, teams, invitations, limits (BR1, BR14, BR15), permission module, shares (BR2, BR3, BR16), ownership (BR17), notices (BR6). R6: voice (BR9), AI (BR8). R7: soft delete (BR4, BR5), audit log, TLS evidence (BR11). Attachment limits (BR10): attachment service.

## Decisions and alternatives
| Decision | Why | Rejected |
|----------|-----|----------|
| Server-assigned versions | Client clocks drift | Client timestamps |
| Edit after delete becomes a recovered copy | Keeps text and the delete | Resurrect the note |
| TD1: revoke shares in both directions on removal (BR16) | No access outlives the team | Only received shares revoked |
| TD2: multiple owners, last owner cannot leave (BR17) | A team cannot get stuck | One fixed owner |
| Removal delivered by change log and id reconcile, not by notice | Works for devices offline for months | Notice with expiry |
| Notices in-app only | Cheap; user decision | Push now |
| Min supported app version | About 10 users | Long-lived old protocols |
| Live socket built in P3a (kept) | One transport and one permission path from the start | Polling only until P5 |
| Server in Go with PostgreSQL, Docker first (user) | User's choice and focus; Postgres suits the limits, permissions and change log; one small binary | Node + Postgres (simpler Yjs and shared code, recommended earlier), Go/Node + Mongo (weaker for relational rules) |
| Server stores and relays raw Yjs updates | Go has no mature Yjs port | Parsing Yjs in Go |

## Risks and issues
| ID | Risk or unresolved item | L / I | Affects | Handling and fallback | Decision needed | When |
|----|-------------------------|-------|---------|-----------------------|-----------------|------|
| RI1 | Team removal and shares the removed user gave | M / H | Share, Membership | Decided TD1 (BR16) | Done | Before P4 |
| RI2 | Team could lose its last owner | M / H | Membership | Decided TD2 (BR17) | Done | Before P3b |
| RI3 | Rich-text editor on Yjs may not work well in React Native | M / H | Editor | P1 spike; on no-go stop and ask | No | P1 |
| RI4 | Auth library not chosen; Expo support unverified | L-M / H | Auth | Choose in P3a; if none works on Expo, stop and ask (options: another library, a thin custom layer) | No | P3a |
| RI5 | Host backups or encryption at rest unavailable | M / M | Operations | Exit condition of P3a/P3b; fallback: change host, or encrypt volume or data in the app | No | P3a, P3b |
| RI6 | Permission module might not suit all paths | M / H | Permission module | One interface, tests per path | No | P3a |
| RI7 | Change-log cursor could skip rows under concurrent commits | M / H | Change log | Commit-order-safe cursor, concurrency test | No | P3a |
| RI8 | Yjs growth, compaction, purge vs restore | M / M | Yjs document | Measure in P3a; if a doc outgrows the limit, split or archive and tell the user; restore vs purge decided by the delete rules above | No | P3a |
| RI9 | OS speech recognizers may send audio to Apple or Google | M / M | Voice | Consent notice and ship; if the user objects, switch to a build without dictation | No | P7 |
| RI10 | Prompt injection, cost and manipulation by a shared note in AI | M / H | AI service | No tools, plain text, atomic caps, readable notes only; manipulation of answers by a shared note is accepted and stated in the consent | Yes: confirm in P8 | P8 |
| RI11 | Notices only at next sync or app open | H / L | Notices | Accepted by the user | Done | none |
| RI12 | Vietnamese full-text tokenizer unavailable | M / M | Search | ASCII-normalization fallback | No | P2 |
| RI13 | PROJECT.md stale (one team, Better Auth, push, out of scope) | H / L | Profile | Profile sync after approval | Yes: approve edits | After approval |
| RI14 | Audit log retention too short, or restore drifts invitations and memberships | M / M | Audit log | Keep the log in a store with long retention; runbook step re-applies invite use and memberships | No | P3b |
| RI15 | Limit checks race under concurrent requests | M / M | Limits and teams | One transaction for check and consume; concurrency tests | No | P3b |
| RI17 | Yjs compaction and text extraction are hard in Go (no mature port) | H / H | Live gateway, Yjs document, AI | Raw-update log and relay; P3a spike of Yrs-in-wazero versus a Node helper; measured gate; fallback client-side compaction with size caps; on failure stop and ask (option: move the server to Node) | Yes: confirm if the spike fails | P3a |
| RI18 | Wire contract drifts between the Go server and the TypeScript app | M / M | API, socket | One written schema (OpenAPI plus message spec), contract tests on both sides, generated types for the app | No | P3a |
| RI19 | Throwaway Node dev server (P1) and the Go server differ in protocol | L / L | Sync | P1 server is deleted in P3a; the Go gateway implements the same sv/update messages, tested by the two-client harness | No | P3a |
| RI16 | Both-direction revoke surprises users and discards third parties' unsynced edits (BR6) | M / M | Shares | Preview before confirming; users are told | No | P4 |
