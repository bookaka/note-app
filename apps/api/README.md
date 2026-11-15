# note API (Go)

The server for the note app: Go 1.26, Gin, PostgreSQL 17, run with Docker Compose. It is
client-agnostic: the Expo app uses it now, a web app can use it later.

- HTTP contract: [`api/openapi.yaml`](api/openapi.yaml) (served at `/openapi.yaml`); TypeScript types
  are generated from it into `packages/shared/src/api.generated.ts` with `pnpm gen:api`.
- Live socket: [`api/live-protocol.md`](api/live-protocol.md) (`/v1/live`).
- Design and decisions: `docs/vibebuild/p3a-api/` (requirements, design, tasks with a record of every
  deviation, measurements, build log).

Status: local development only. Nothing is deployed; production hosting, backups and encryption
at rest come in P3b. Google sign-in has only been tested against a fake provider.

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
| `internal/yjs`                         | the Yjs engine seam (pure-Go port `github.com/Deln0r/ygo`, pinned)                                   |
| `internal/db`                          | pool, `InTx` (lock and statement timeouts), embedded migrations with checksums                       |
| `internal/e2e`                         | whole-server tests: five devices, convergence over a fake network, races, consistency, log redaction |
| `deploy/caddy`                         | TLS proxy for the `tls` compose profile                                                              |

## Running locally

Secrets come only from the environment. Nothing in the repository holds a value: `.env.example` lists
names, `.env` is git-ignored and never read by tooling. For local use pick a **throwaway** database
password and set it in your shell (or in a git-ignored `apps/api/.env`):

```powershell
$env:POSTGRES_PASSWORD = "<a throwaway local password>"
pnpm api:up        # docker compose up --build -d: Postgres + the server on 127.0.0.1:8080
pnpm api:down      # stop (add -v by hand to also drop the local database volume)
```

`GET http://127.0.0.1:8080/health` answers `{"status":"ready"}` only while the database answers.
Migrations run at start (`MIGRATE_ON_START=true` in compose; the server default is false, and then it
only checks that the embedded migrations match their recorded checksums).

The first account (there is no sign-up; accounts are invite-only):

```powershell
docker compose run --rm -T api admin bootstrap --email you@example.com
# the password is read from stdin or the terminal, never from arguments or the environment
docker compose run --rm -T api admin reset-password --email you@example.com
```

Runbook notes: `bootstrap` works only on an empty system; if every account is disabled the way back is
SQL. A password reset ends every session of the account and closes its live sockets, also from this
separate process (through the `session_revoked` notification). Passwords are not Unicode-normalised.

### Settings

| Variable                                                                                                  | Default          | Meaning                                                                                                            |
| --------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                                                                            | (required)       | Postgres connection string                                                                                         |
| `JWT_SIGNING_KEY`                                                                                         | (required)       | signs access tokens (HS256): base64 of at least 32 random bytes; keep it secret, the same on every server instance |
| `API_ADDR`                                                                                                | `127.0.0.1:8080` | listen address                                                                                                     |
| `MIGRATE_ON_START`                                                                                        | `false`          | apply migrations at start                                                                                          |
| `LOG_LEVEL`                                                                                               | `info`           | `debug`, `info`, `warn`, `error`                                                                                   |
| `CORS_ALLOWED_ORIGINS`                                                                                    | empty            | browser origins allowed (HTTP and the socket's `Origin`)                                                           |
| `TRUSTED_PROXIES`                                                                                         | empty            | proxies whose `X-Forwarded-For` is believed                                                                        |
| `MIN_APP_VERSION`                                                                                         | empty            | older clients get 426 (HTTP) or 4426 (socket)                                                                      |
| `PURGE_INTERVAL`                                                                                          | `1h`             | how often deleted notes past their 30 days are purged                                                              |
| `OAUTH_ALLOWED_REDIRECTS`, `PUBLIC_BASE_URL`, `GOOGLE_ISSUER`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | empty            | Google link-only sign-in (off when unset)                                                                          |
| `TEST_DATABASE_ADMIN_URL`                                                                                 | empty            | tests only: admin connection used to create one database per test                                                  |

A missing or malformed setting stops the server with a message that names the variable, never its value.

### TLS profile

`pnpm api:tls-check` starts Caddy in front of the server (profile `tls`: HTTPS on 127.0.0.1:8443 with
Caddy's local CA, plain HTTP on 127.0.0.1:8081 only redirects, the proxied server publishes no port) as
a throwaway compose project, checks it, and removes it. To run it by hand:
`docker compose --profile tls up -d db api-tls caddy`.

## Checks and tests

```powershell
pnpm api:fmt-check   # gofmt
pnpm api:vet         # go vet
pnpm api:test        # unit tests
pnpm api:test-int    # integration tests (need TEST_DATABASE_ADMIN_URL, see below)
pnpm test            # JS tests, including the generated-types drift check
pnpm lint; pnpm typecheck; pnpm secret-scan
```

Integration tests use one throwaway Postgres server and make a fresh database per test from a migrated
template. Start one with a throwaway password and point the tests at it:

```powershell
docker run -d --rm --name note-testdb -p 127.0.0.1:55432:5432 -e POSTGRES_USER=note -e POSTGRES_PASSWORD=<throwaway> postgres:17-alpine
$env:TEST_DATABASE_ADMIN_URL = "postgres://note:<throwaway>@127.0.0.1:55432/postgres?sslmode=disable"
pnpm api:test-int
```

Without `TEST_DATABASE_ADMIN_URL` the integration tests skip. Some tests also read Go output back with
real JS Yjs and the editor schema (`apps/mobile/src/yjs-fixtures/*.ts`, run through `tsx`); they skip
when `node_modules` is missing. The race detector needs cgo; this Windows PC has none, so it runs in a
`golang:1.26-alpine` container (CI runs it on Linux). CI (`.github/workflows/ci.yml`) has never run:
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

## Known limits

- Purged rows can remain in dead tuples until vacuum, in the WAL and in backups (RI19).
- All writes serialize on the change-log counter row: fine for about ten users (measured in
  `docs/vibebuild/p3a-api/measurements.md`, RI4).
- The Yjs port has not had an external security audit (RI13); updates are size-capped before decoding.
- One server instance: the live hub is in memory; a restart closes every socket (1001) and clients
  re-sync from their state vectors.
