# Project profile: note
<!-- Written by vb-init. Every value ends with a source tag: [user] | [detected: <file>] | [proposed] | [decided: <topic>] | unknown -->
Last reviewed: 2026-11-03
Mode when created: empty

## Purpose
- What: Note app for personal and team notes, easy-to-use UI, sync across many devices, real-time co-editing [user]
- Users: Small teams, about 10 users in total; a user can belong to several teams (creates at most 3); invite-only accounts [decided: project-plan]
- Goals: Easy to use; sync across many devices; offline use that syncs when network returns; voice assistant; iOS and Android; Vietnamese and English UI and voice; AI answers over notes the user can read [decided: project-plan]
- Out of scope: end-to-end encryption; web and desktop apps in the first release (the Go API is built client-agnostic so a web app can use it later) [user]; billing and paid plans; scale beyond about 10 users [decided: project-plan]. Open sign-up and phone push were out of scope until the user asked for them [user, 2026-12-23]; both exist and are off until the server is set up for them (docs/runbook.md)

## Stack and structure
- Languages: TypeScript (strict) for the app and shared types; Go for the server (from P3a; the P1 dev server stays Node and is deleted) [user]
- Frameworks and libraries: React Native (Expo), Expo Router, Yjs (CRDT for note text), Zustand, expo-sqlite [proposed]; rich-text editor not chosen (P1 go/no-go); speech uses the platform recognizer, no separate speech service [decided: project-plan]
- Server framework: Gin (Go HTTP) with a WebSocket library for the live gateway [user]; the library is `github.com/coder/websocket` [decided: p3a-api]
- Datastores: SQLite on device; PostgreSQL on server (pgx with hand-written SQL, no sqlc; goose migrations embedded in the binary with a checksum manifest), run with docker compose locally first [decided: p3a-api]; object storage for attachments; Yjs on the Go server stored as a raw update log plus one snapshot per note, compacted by the pure-Go port `github.com/Deln0r/ygo` (spike S1) [decided: p3a-api]
- External services: password sign-in through Authboss behind our own bearer sessions; Google link-only sign-in through `x/oauth2` + `go-oidc` (tested only with a fake provider) [decided: p3a-api]; cloud LLM for AI answers, provider chosen in P8; Fly.io hosting [proposed]
- Package manager / runtime: pnpm workspaces for the app (Node on the PC is 25.9.0; profile target 22 LTS); Go 1.26 and Docker 29 are installed on the PC for the server [user]
- Layout: apps/mobile (Expo app; `app/` routes with expo-router, `src/store` local SQLite store with folders, notes, bodies, search, trash and outbox, `src/sync` API client, session (JWT + refresh in secure storage), outbox push, feed pull, sync loop, live socket and notices, `src/i18n` Vietnamese and English catalogs, `src/components` shared UI, `editor-web/` the editor page built by `pnpm build:editor`) [decided: p2-local-notes], apps/api (Go server with docker-compose.yml and the `tls` profile; see apps/api/README.md), packages/shared (TypeScript types incl. the generated `api.generated.ts`, CRDT schema), scripts/ (Node helpers and their tests), docs/ [detected: P3a-api]. `apps/server` (P1 dev server) was deleted in P3a-api; its archive is `docs/vibebuild/p3a-api/p1-reference/` [decided: p3a-api] The API has `apps/api/internal/folders` (folders service) next to notes [decided: p3a-app] and `apps/api/internal/teams` (teams, invitations, account limit) [decided: p3b-teams].

## Commands (root, run from the repository root; verified in P3a-api on 2026-11-14)
- install: `pnpm install` (exits 1 only for pnpm 12's "ignored build scripts: esbuild" until `pnpm approve-builds`) [detected: package.json]
- dev (app): `pnpm --filter mobile start` [proposed]
- lint: `pnpm lint` (ESLint + Prettier check) [detected: package.json]
- typecheck: `pnpm typecheck` (tsc for root, mobile and the editor bundle) [detected: package.json]
- test (JS): `pnpm test` (Vitest; includes the generated-types drift check) [detected: package.json]
- secret scan: `pnpm secret-scan` [detected: package.json]
- API types: `pnpm gen:api` (openapi-typescript 7.13.0) [detected: package.json]
- server (Go): `pnpm api:up` / `pnpm api:down` (docker compose, needs `POSTGRES_PASSWORD` and `JWT_SIGNING_KEY` (base64, at least 32 bytes) in the shell), `pnpm api:fmt-check`, `pnpm api:vet`, `pnpm api:test` [detected: package.json]
- Postgres: only through Docker Compose (no local Postgres since 2026-11-24); profiles default (db, api), `tls`, `test` (testdb in memory, gotest) [decided: user 2026-11-24]
- test (integration): `pnpm api:test-int` (starts the compose test database and removes it; `TEST_DATABASE_ADMIN_URL` overrides) [decided: user 2026-11-24]
- race detector: `pnpm api:test-race` (compose `gotest` container with cgo) [decided: user 2026-11-24]
- TLS check: `pnpm api:tls-check` (throwaway compose project, removed afterwards) [detected: package.json]
- sync end-to-end: `pnpm sync:e2e` (on the compose test database unless `TEST_DATABASE_ADMIN_URL` is set; throwaway database, random key and password, the real server on a free port, the app sync engine in Node; everything removed afterwards) [decided: p3a-app]
- backups: `pnpm db:backup` (compose database, or `BACKUP_DATABASE_URL`) and `pnpm db:restore-drill` (`DRILL_ADMIN_URL`, `AUDIT_FILE`; throwaway database, removed afterwards) [decided: p3b-teams]
- operator: `api admin account-limit [--set N] | remove-user --email | replay-audit --since | migrate` [decided: p3b-teams]
- migrations: SQL files in `apps/api/internal/db/migrations` (goose), recorded with `go run ./cmd/migsum` in apps/api; applied files are never edited (a test and the startup check compare checksums) [decided: p3a-api]

## Conventions
- Code: Prettier + ESLint; camelCase vars, PascalCase components, kebab-case files; typed errors, no silent catch; structured logs (Go `log/slog`) on server; Go code formatted with gofmt and checked with go vet [proposed]
- Tests: next to source as *.test.ts; sync/merge and offline-queue code must have tests incl. two-device conflicts; Maestro e2e and the ~80% coverage target are optional, only if cheap [decided: project-plan]

## Working agreement
- Gates: off [user]
- Commits: only when the user asks, on a feature branch, never pushed without approval [user, 2026-11-24]
- Build cadence: after-all [user]
- Proposals before writing: on [user]

## Protected areas
- packages/shared CRDT schema: changes can break synced data [proposed]
- apps/api auth package (Go server): security-sensitive [proposed]
- Permission module, audit log, invitation and limit code: security-sensitive; every access path must use the permission module [decided: project-plan]
- Applied DB migrations: never edit, add new ones [proposed]
- .env* files: never read or commit [proposed]

## Risk signals (added to the defaults in flow.md; any hit means the `risky` track)
- Sync/CRDT merge logic and offline queue (data-loss paths) [proposed]
- Note deletion; sharing and permissions between team members [proposed]
- Auth; voice data and microphone permission; DB migrations [proposed]
- Team and ownership changes; invitations and account or team limits; AI over private notes; attachment download and purge; backup and restore [decided: project-plan]

## Git and deploy
- Branches: trunk-based, protected `main`, short-lived `feat/*` and `fix/*` [proposed]
- Commits: Conventional Commits [proposed]
- PRs: required; CI green and 1 review [proposed]
- Environments / deploy: production plus a pre-migration backup; a staging app is optional; server via GitHub Actions to Fly.io; mobile via EAS Build (TestFlight/internal track first); owner approves releases [decided: project-plan]
- Secrets: committed `.env.example`, gitignored `.env`; prod in Fly.io and EAS secrets. Names: DATABASE_URL, AUTH_SECRET, LLM_API_KEY [decided: project-plan]; the API signs access tokens with JWT_SIGNING_KEY (env only) [decided: p3a-app]

## Definition of done
- Tests pass; lint and typecheck clean; sync changes verified offline and re-syncing; reviewed; docs updated; no secrets committed [proposed]

## Proposed setup (empty project only; not created yet)
- pnpm monorepo with apps/mobile, apps/server, packages/shared; ESLint, Prettier, Vitest; GitHub Actions CI (lint, typecheck, tests, secret scan); Fly.io and EAS deploy; `.env.example`

## Open items
- Host, encryption at rest and off-site backup storage (P3b built the backup and drill tooling; the host choice needs the user); Vietnamese offline recognition (P7); AI provider and consent about manipulation by shared notes (P8). Decided in P3a-api: auth (Authboss + own bearer sessions, Google link-only via x/oauth2 + go-oidc). P1 editor: conditional go (TipTap/ProseMirror in a web view on Yjs; Vietnamese Telex/VNI typing on a real phone and dictation still to prove, see p1-editor-spike/go-no-go.md).
