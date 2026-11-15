# Build log: p3a-api
Long evidence that does not belong in `05-tasks.md`.

## T5: images and hardening (2026-11-04)
- `postgres:17-alpine` = `postgres@sha256:c7526c0f6c3f30260a563d7bcf8ad778effac59a44f8ffa86678c35418338609`
- `golang:1.26-alpine` = `golang@sha256:a2012b4a1d1f9f7e9f44e0d39b805a901e856b1dd80b4e6ee4338db547050308`
- `gcr.io/distroless/static-debian12:nonroot`: pinned by tag only at first; since T32 (2026-11-14) also by digest `sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab` (from the registry index), in the Dockerfile with the golang digest above; compose pins postgres and caddy by digest too.
- Container check: `user=nonroot:nonroot readonly=true capdrop=[ALL] secopt=[no-new-privileges:true]`.
- Health: `{"status":"ready"}` 200 with the database up; `{"status":"unavailable"}` 503 with the database container stopped; ready again after it restarted. Startup log shows "migrations applied" and "listening", and no secret values.
- The local database password is a throwaway set only in the shell (`POSTGRES_PASSWORD`, `TEST_DATABASE_ADMIN_URL`); it is not written to any file in the repository.

## T15: first account through Docker (2026-11-04)
Commands run from `apps/api` with `POSTGRES_PASSWORD` set in the shell (throwaway local value):
- `printf '%s\n' '<password>' | docker compose run --rm -T api admin bootstrap --email owner@example.test --username boss` printed the audit line (`account_bootstrapped`, user id only) and "created the first account".
- The same command again: "error: an account already exists; use reset-password to change its password".
- `POST /v1/auth/login` with the new account returned a token, user id, email and username; a wrong password returned `{"error":{"code":"unauthenticated",...}}` with a request id.
This created a local development account in the compose volume (`note-api_dbdata`); `docker compose down -v` removes it.

## T31: TLS profile check (2026-11-14)
- `caddy:2.10-alpine` = `caddy@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d` (image created 2026-02-11).
- `node scripts/check-tls.mjs` (also `pnpm api:tls-check`) starts project `note-api-tlscheck` (fresh volumes, random database password held only in the script's memory, database on 127.0.0.1:55433), runs the checks and removes everything with `down -v`. Output:
  ```
  PASS HTTPS on 127.0.0.1:8443 with the proxy's root certificate: 200 {"status":"ready"}
  PASS the same call without that certificate is refused: UNABLE_TO_GET_ISSUER_CERT_LOCALLY
  PASS plain HTTP on 127.0.0.1:8081 redirects to HTTPS: 301 Location: https://localhost:8443/health
  PASS the api-tls container publishes no port: publishers: []
  ALL TLS CHECKS PASSED
  ```
- Encryption at rest: pending until the hosting choice in P3b (PR12). Not claimed here.
