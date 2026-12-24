# note API (Go)

The server for the note app: Go 1.26, Gin, PostgreSQL 17, run with Docker Compose. It is
client-agnostic: the Expo app uses it now, a web app can use it later.

- HTTP contract: [`api/openapi.yaml`](api/openapi.yaml) (served at `/openapi.yaml`); TypeScript types
  are generated from it into `packages/shared/src/api.generated.ts` with `pnpm gen:api`.
- Live socket: [`api/live-protocol.md`](api/live-protocol.md) (`/v1/live`).
- Design and decisions: `docs/vibebuild/p3a-api/` (requirements, design, tasks with a record of every
  deviation, measurements, build log).

Status: local development only. Nothing is deployed; production hosting and encryption at rest are
still to be chosen (see "Backups and restore drill"). Google sign-in has only been tested against a
fake provider.

## Layout

| Path                                   | What                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `cmd/api`                              | the server binary, `admin` subcommands, container health probe                                       |
| `cmd/migsum`                           | records new migration files in `internal/db/migrations.sum` (append-only)                            |
| `internal/httpapi`                     | router, middleware, handlers; every route goes through `Router.Register`                             |
| `internal/permission`                  | the only place that decides access to a note (`Granted`, `Scope`, `Maintain`)                        |
| `internal/auth`, `internal/admin`      | sessions, password sign-in (Authboss), Google link-only, throttle; operator commands                 |
| `internal/notes`, `internal/changelog` | note metadata, idempotency keys, the global change log                                               |
| `internal/bodysync`                    | Yjs update log, snapshots, consistent reads, compaction worker                                       |
| `internal/live`                        | WebSocket gateway: auth, follow, relay, limits, session revocation                                   |
| `internal/lifecycle`                   | soft delete, restore, delete now, purge job, recovered copies                                        |
| `internal/notices`                     | in-app notices                                                                                       |
| `internal/teams`                       | teams, memberships, invitations, the account limit; operator removal and audit replay                |
| `internal/shares`                      | per-note shares: share, revoke, leave, end through a team, removal preview                           |
| `internal/attachments`                 | images and files of notes: content-addressed blob store, upload limits, download, sweep              |
| `internal/ai`                          | AI summaries and questions: provider strategy (`Provider`), consent, daily caps, readable notes only |
| `internal/yjs`                         | the Yjs engine seam (pure-Go port `github.com/Deln0r/ygo`, pinned)                                   |
| `internal/db`                          | pool, `InTx` (lock and statement timeouts), embedded migrations with checksums                       |
| `internal/e2e`                         | whole-server tests: five devices, convergence over a fake network, races, consistency, log redaction |
| `deploy/caddy`                         | TLS proxy for the `tls` compose profile                                                              |

## Running locally

Everything that needs Postgres runs in Docker Compose (`docker-compose.yml`); no local Postgres or
Postgres tools are needed. Secrets come only from the environment: nothing in the repository holds a
value (`.env.example` lists names). `pnpm api:up` writes a git-ignored `apps/api/.env` with a random
local database password and signing key the first time, unless the shell sets `POSTGRES_PASSWORD` and
`JWT_SIGNING_KEY` (delete the file and the volume to start over).

```powershell
pnpm api:up        # docker compose up --build -d: Postgres + the server on 127.0.0.1:8080
pnpm api:down      # stop (docker compose down -v by hand also drops the local volumes)
```

| Profile   | Services                                                            | Used by                                                                             |
| --------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| (default) | `db`, `api`                                                         | `pnpm api:up`, `pnpm db:backup`                                                     |
| `tls`     | `db`, `api-tls`, `caddy`                                            | `pnpm api:tls-check` (its own throwaway project)                                    |
| `test`    | `testdb` (Postgres in memory, 127.0.0.1:55432), `gotest` (Go + cgo) | `pnpm api:test-int`, `pnpm api:test-race`, `pnpm sync:e2e`, `pnpm db:restore-drill` |

`GET http://127.0.0.1:8080/health` answers `{"status":"ready"}` only while the database answers.
Migrations run at start (`MIGRATE_ON_START=true` in compose; the server default is false, and then it
only checks that the embedded migrations match their recorded checksums).

The first account (there is no sign-up; accounts are invite-only):

```powershell
docker compose run --rm -T api admin bootstrap --email you@example.com
# the password is read from stdin or the terminal, never from arguments or the environment
docker compose run --rm -T api admin reset-password --email you@example.com
```

Other operator commands (all read only `DATABASE_URL`):

```powershell
docker compose run --rm -T api admin account-limit             # accounts in use and the limit (default 10)
docker compose run --rm -T api admin account-limit --set 12    # takes effect at once, no restart
docker compose run --rm -T api admin remove-user --email x@example.com
docker compose run --rm -T api admin migrate                   # apply migrations (the restore drill uses it)
```

`remove-user` disables the account (it stops counting against the limit and cannot sign in), ends
its sessions and its memberships. Where it was a team's last owner, the longest-standing member
becomes owner; a team it was alone in is deleted. Its notes stay. Accounts are otherwise created
only through team invitations (`POST /v1/invitations/accept`); see `docs/vibebuild/p3b-teams/design.md`.

Runbook notes: `bootstrap` works only on an empty system; if every account is disabled the way back is
SQL. A password reset ends every session of the account and closes its live sockets, also from this
separate process (through the `session_revoked` notification). Passwords are not Unicode-normalised.

### Settings

| Variable                                                                                                     | Default                   | Meaning                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                               | (required)                | Postgres connection string                                                                                                                                                       |
| `JWT_SIGNING_KEY`                                                                                            | (required)                | signs access tokens (HS256): base64 of at least 32 random bytes; keep it secret, the same on every server instance                                                               |
| `API_ADDR`                                                                                                   | `127.0.0.1:8080`          | listen address                                                                                                                                                                   |
| `MIGRATE_ON_START`                                                                                           | `false`                   | apply migrations at start                                                                                                                                                        |
| `LOG_LEVEL`                                                                                                  | `info`                    | `debug`, `info`, `warn`, `error`                                                                                                                                                 |
| `CORS_ALLOWED_ORIGINS`                                                                                       | empty                     | browser origins allowed (HTTP and the socket's `Origin`)                                                                                                                         |
| `TRUSTED_PROXIES`                                                                                            | empty                     | proxies whose `X-Forwarded-For` is believed                                                                                                                                      |
| `MIN_APP_VERSION`                                                                                            | empty                     | older clients get 426 (HTTP) or 4426 (socket)                                                                                                                                    |
| `PURGE_INTERVAL`                                                                                             | `1h`                      | how often deleted notes past their 30 days are purged                                                                                                                            |
| `OAUTH_ALLOWED_REDIRECTS`, `PUBLIC_BASE_URL`, `GOOGLE_ISSUER`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`    | empty                     | Google link-only sign-in (off when unset)                                                                                                                                        |
| `WEB_URL`                                                                                                    | empty                     | Where the web version is served; note links are built from it (https://notes.example.com)                                                                                        |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM`                                      | empty, `587`              | The mail service for password reset and sign-up links (off when unset): 465 speaks TLS from the start, any other port must offer STARTTLS. Needs `WEB_URL`, where the links open |
| `SIGN_UP_OPEN`                                                                                               | `false`                   | `true`: anyone may create an account by proving an email address, up to the account limit. Needs `SMTP_HOST`                                                                     |
| `PHONE_PUSH`, `EXPO_ACCESS_TOKEN`                                                                            | `false`, empty            | `true`: push notifications for the phone app through Expo's push service; the token only for an Expo project that asks for one                                                   |
| `MCP_ENABLED`                                                                                                | `false`                   | AI agents (Claude…) may sign in and use `/mcp`; needs `PUBLIC_BASE_URL` (https); see `docs/agents.md`                                                                            |
| `AUDIT_LOG_PATH`                                                                                             | empty                     | also append audit lines to this file (compose: `/var/log/note/audit.log` on the `auditlog` volume)                                                                               |
| `ATTACHMENTS_DIR`                                                                                            | `data/attachments`        | where attachment bytes are stored (compose: the `attachments` volume)                                                                                                            |
| `ATTACHMENTS_STORE`, `R2_ACCOUNT_ID`, `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | `fs`, empty               | `fs` keeps attachment bytes in `ATTACHMENTS_DIR`; `r2` keeps them in a Cloudflare R2 bucket (see "Attachments on R2")                                                            |
| `ATTACHMENT_QUOTA_BYTES`                                                                                     | `1073741824`              | the most attachment bytes one account may upload                                                                                                                                 |
| `AI_PROVIDER`                                                                                                | empty (off)               | the AI service (`disabled`, `gemini`, `echo` for tests); `gemini` needs `GEMINI_API_KEY`                                                                                         |
| `GEMINI_API_KEY`, `GEMINI_MODEL`                                                                             | empty, `gemini-2.5-flash` | the key (server only, never in the repo) and the model of the `gemini` provider                                                                                                  |
| `AI_DAILY_REQUESTS`, `AI_DAILY_TOKENS`                                                                       | `20`, `200000`            | AI caps per user per UTC day                                                                                                                                                     |
| `TEST_DATABASE_ADMIN_URL`                                                                                    | empty                     | tests only: admin connection used to create one database per test                                                                                                                |

A missing or malformed setting stops the server with a message that names the variable, never its value.

### TLS profile

`pnpm api:tls-check` starts Caddy in front of the server (profile `tls`: HTTPS on 127.0.0.1:8443 with
Caddy's local CA, plain HTTP on 127.0.0.1:8081 only redirects, the proxied server publishes no port) as
a throwaway compose project, checks it, and removes it. To run it by hand:
`docker compose --profile tls up -d db api-tls caddy`.

## Asking your notes (recall)

`POST /v1/recall` finds the passages of the notes you can read that best answer a question, by
meaning and by words together (`internal/recall`). Notes are cut into passages, embedded by the
`embed` service (`EMBED_URL`, `EMBED_MODEL`; the compose files start it) and stored with pgvector
(`note_chunks`, migration 0027). The indexer runs in the background `EMBED_INDEX_DELAY` (default
20s) after a note's last change. Without `EMBED_URL` the route is not mounted and nothing is indexed.
Nothing goes to a third party. Quality check with the real model (skipped unless the variable is set):

```powershell
docker compose up -d embed
$env:RECALL_EMBED_URL = "http://127.0.0.1:8090"
go test -tags integration -run RealModel -v ./internal/recall/
```

## AI answers (P8)

Off until a provider is configured. To add one: implement `ai.Provider` in `internal/ai/<name>.go`
with the vendor's official SDK (for Claude: `github.com/anthropics/anthropic-sdk-go`, model
`claude-opus-5-5`), add a case to `ai.NewProvider` that reads its key from the environment, and set
`AI_PROVIDER=<name>`. Providers only receive text the service already authorized; consent, caps, the
choice of readable notes and the prompt (note text is data, never instructions) stay in `ai.Service`.

### The notes chat (`POST /v1/ai/chat`)

Mounted with `/v1/recall` (it needs the embedding service). A question finds passages of the notes
the caller can read (the same search as `/v1/recall`) or reads the one note `note_id` names, and only
those passages go to the AI service (Gemini in production). The reply is checked in code before it
is returned (`internal/ai/chat.go`, `verify`): each point must cite a passage that was sent and quote
words that are in it, otherwise it is dropped; with nothing left, `found` is false. Checklist marks
(`[x]` / `[ ]`) reach the AI service and a note's checklist is counted by the server. What the AI adds
from its own knowledge comes back apart, in `extra`, and only when `allow_extra` is true. The key goes
in a request header and is never logged. Not exercised against the real Gemini API in the repo's
tests (they use a local stand-in server); try it once with a real key before relying on it.

## Backups and restore drill

```powershell
pnpm db:backup          # pg_dump of the compose database into backups/ (git-ignored) + metadata
docker compose cp api:/var/log/note/audit.log ../../backups/audit.log   # from apps/api
$env:AUDIT_FILE = "backups/audit.log"
pnpm db:restore-drill   # newest backup -> throwaway database (compose testdb) -> migrate -> replay audit -> checks
```

Without `DRILL_ADMIN_URL` the drill uses the compose test database and runs `psql`/`pg_restore` inside
it, so no Postgres tools are needed on this PC.

`BACKUP_DATABASE_URL` dumps any reachable Postgres instead of the compose one (`PG_BIN` points at
the Postgres tools when they are not on PATH). The drill checks the dump's SHA-256, restores it into
a throwaway database, runs `api admin migrate` and `api admin replay-audit --since <backup time - 5
min>` over the audit file, checks that every team has an owner, no session is open, purged notes
hold no text and no spent invitation works, writes `backups/drill-<time>.txt`, and drops the
database. Replay re-applies team deletions, removals, leaves, role changes, invitation use and
revocations, account removals, the account limit and every purge; it ends every session and clears
the password of accounts that changed it after the backup (the operator runs `reset-password`).
Accounts, teams and notes created after the backup cannot come back; the report lists them.

Attachment bytes are not in the database: back up the `attachments` volume (or `ATTACHMENTS_DIR`)
at the same time as the database (with `ATTACHMENTS_STORE=r2` they are in the bucket: see below). A restore with older files than rows shows missing images; one with
newer files only keeps unreferenced bytes until the hourly sweep.

Rules for real use: keep backups and the audit file on a different machine from the database, run a
backup at least daily (up to one day of loss is accepted), and run the drill after any change to the
backup setup. Production hosting (managed Postgres with its own backups and encryption at rest) is
not chosen yet; the scripts work against any Postgres.

## Checks and tests

```powershell
pnpm api:fmt-check   # gofmt
pnpm api:vet         # go vet
pnpm api:test        # unit tests
pnpm api:test-int    # integration tests (starts the compose test database, removes it after)
pnpm api:test-race   # every Go test with the race detector, in the compose "gotest" container
pnpm test            # JS tests, including the generated-types drift check
pnpm lint; pnpm typecheck; pnpm secret-scan
```

Integration tests use one throwaway Postgres server and make a fresh database per test from a migrated
template. `pnpm api:test-int` starts the compose `testdb` (profile `test`, data in memory, reachable only
from this PC) and removes it afterwards; `pnpm api:testdb-up` / `api:testdb-down` keep one running for
`go test -tags integration` from an editor (`TEST_DATABASE_ADMIN_URL=postgres://note@127.0.0.1:55432/postgres?sslmode=disable`).
Setting `TEST_DATABASE_ADMIN_URL` yourself points every script at another server instead. Plain
`go test -tags integration` without it skips the database tests. Some tests also read Go output back with
real JS Yjs and the editor schema (`apps/mobile/src/yjs-fixtures/*.ts`, run through `tsx`); they skip
when `node_modules` is missing. The race detector needs cgo; this Windows PC has none, so
`pnpm api:test-race` runs it in the compose `gotest` container (CI runs it on Linux). CI (`.github/workflows/ci.yml`) has never run:
there is no repository yet.

## Notes for client authors

- Every request: `Authorization: Bearer <token>`, `X-Client-Version`, `X-Client-Platform`; mutating
  note calls take an `Idempotency-Key` (retry with the same key; the stored answer is replayed).
- Change feed (`GET /v1/changes`): rows come in commit order. An `upsert` row may embed a note that is
  **newer** than the row; use `note.version`, not the row's `version`, for what you store. A body
  change also appears as an `upsert` (the note's version counts body appends too), so a polling device
  knows to fetch `GET /v1/notes/{id}/doc`. A `notice` row means "fetch `/v1/notices`".
- `PATCH` is last-writer-wins; `superseded: true` means another write (metadata or body) came between.
- An edit to a deleted note is not applied: it lands in your recovered copy (one per deleted note and
  user), answered `409 note_deleted` with `recovered_note_id` (socket: `rejected`).
- `410 note_purged`: the note is gone for good; keep your local copy. Its id can never be reused.
- A `500 internal` can be a lock timeout or deadlock under load; retrying with the same
  `Idempotency-Key` is safe.
- Socket: send `auth` within 5 s; on a 4006 at connect, retry after a random, growing wait.
- Teams: online only (`/v1/teams`, `/v1/invitations/*`). Create a team with a client-chosen id and
  reuse it on retry. An invitation code (`ni_...`) is shown once; any unusable code is
  `404 invitation_invalid`. `accept` creates an account (counts against the limit), `join` adds an
  existing account (does not). A non-member gets `404 forbidden_or_missing`; a member asking for an
  owner action gets `403 not_owner`; the last owner gets `409 last_owner`.
- Attachments: `PUT /v1/notes/{id}/attachments/{attachment_id}` with the raw bytes (client-chosen id,
  referred to in the text as `att:<id>`); the type is sniffed (images 10 MB, files 25 MB). Download
  with the bearer token like any call. Retrying the same bytes is safe (200).
- Shares: a note in any answer carries `owner_id` and `access` (`owner` / `shared`). For a shared note
  you may change text and title only (`403 not_owner` otherwise); `folder_id` is always null. A
  `revoked` feed row means your access ended: delete the local copy and its queued edits. A
  `tombstone` for a shared note means the owner deleted it (it is not in your trash); an `upsert`
  brings it back.

## Attachments on R2

With `ATTACHMENTS_STORE=r2` the bytes of images and files go to a Cloudflare R2 bucket (any
S3-compatible bucket works) instead of the server's disk. Nothing else changes: the API still checks
who may read a note before it streams a file, so a link to a file is never public. Each blob is one
object named by the SHA-256 of its bytes, the same bytes are stored once, and the hourly sweep deletes
objects no attachment row points at (after a grace period).

1. In Cloudflare create a bucket, then an R2 API token limited to that bucket with Object Read & Write.
2. Put `ATTACHMENTS_STORE=r2`, `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and
   `R2_SECRET_ACCESS_KEY` in the server's environment (never in the repository).
3. Try it: `api admin storage-check` stores a small file of its own, reads it back and deletes it,
   and needs no database.
4. At start the server asks the bucket once. Keys or a bucket it refuses stop the start; a service it
   cannot reach only logs a warning.

An upload is written to a file in `ATTACHMENTS_DIR/tmp` while it is hashed, then sent, so keep that
directory on a disk with room for a few 25 MB files. Moving existing files to R2: copy every file of
the old directory into the bucket under its own name (they are already named by their hash), then switch
the setting.

## Known limits

- Purged rows can remain in dead tuples until vacuum, in the WAL and in backups (RI19).
- All writes serialize on the change-log counter row: fine for about ten users (measured in
  `docs/vibebuild/p3a-api/measurements.md`, RI4).
- The Yjs port has not had an external security audit (RI13); updates are size-capped before decoding.
- One server instance: the live hub is in memory; a restart closes every socket (1001) and clients
  re-sync from their state vectors.
