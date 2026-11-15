# Plan: p3a-api
Inputs: 01-requirements.md v2, 02-options.md v1 (Decision: Y1 pure-Go Yjs port proven by a spike; A2 Authboss with its OAuth2 module), STATUS.md. Version 3 (v2 after the plan critique; v3 after the design critique: smaller sizes (about 34 days), purge brakes and the unlock command dropped, rate limit per identifier and address).

## Approach
Build one Go service (Gin, PostgreSQL, run with `docker compose`) in `apps/api`, contract first. The two unproven choices are proven first, as spikes with a stop-and-ask fallback, before the code that depends on them: the pure-Go Yjs port against real editor updates, and Authboss behind our own bearer-token session layer. Then auth and the permission module, metadata sync with the change log, the Yjs update log and live socket, delete/restore/purge, notices and minimum version, and last the safety and evidence checks. The P1 Node dev server is deleted at the start. Tests run alone against throwaway Postgres containers; the real app connects later (P3a-app).

## Scope
In: AR1 to AR9 of the requirements. Out (consistent with Non-goals): teams, invitations, limits, sharing, presence, attachments, AI, hosting, backups, any mobile app work, the web app.

## Work breakdown
Ordered; a milestone starts when the ones it depends on are done and checked. Sizes are rough focused working days, to be re-estimated in tasks. Spikes S1 and S2 are **entry gates**: a "no go" is a recorded decision for the user before the milestones that depend on them start.
| # | Milestone (outcome) | Depends on | Serves | Size |
|---|---------------------|------------|--------|------|
| M0 | **Foundation.** First, `apps/server` is copied into `docs/vibebuild/p3a-api/p1-reference/` together with a note of the P1 message shape and handshake and fixtures taken from it; then the P1 Node dev server is removed and the workspace still builds. `apps/api` exists with Gin, config from env, structured logs with redaction (no content, tokens or passwords) from the first line of code, a health endpoint, migrations with the **immutability check from the first migration**, the database layer, and `docker compose up` for Postgres plus the server. Go and Docker versions are checked. Go format/vet/test commands, the integration-test setup (a shared throwaway Postgres container with one database per test as the fallback on this PC) and a minimal CI file exist. | none | AR2, AR9.AC1-AC2 | 3 |
| M1 | **Spike S1: Yjs in Go (entry gate for M6a, M6b).** Updates produced by the P1 editor (formatted sample, the 105,939-character note, an offline-merge pair, deletes, an image node) are checked against JS Yjs. **Pass:** the Go merge applied in JS gives the same ProseMirror JSON as the JS merge for every fixture; Go-extracted text equals JS text; a compacted snapshot applied in JS equals the original document; compaction of the 105,939-character note takes at most 5 s and 512 MB on this PC (proposed defaults); concurrent edits from two clients converge. Result and numbers recorded. Fail: stop and ask the user (Go only, no Node). | M0 | AR6.AC5 (F2) | 3 |
| M2 | **Spike S2: Authboss (entry gate for M4).** Timeboxed to 3 days; the code is kept as the seed of M4, including the fake OIDC provider. **Pass:** (a) email or username plus password returns our bearer token; (b) Google OIDC with PKCE against a fake provider succeeds only for an existing account (linked, or verified-email match) and creates no user, session or data for an unknown identity; (c) negative tests refuse `email_verified=false`, a wrong issuer or audience, a missing or replayed state, a wrong PKCE verifier, and an email that changed after linking; (d) a session is revoked at once on API and socket. Also record the cost of approach A1 for comparison. Cannot be met without forking Authboss, or the timebox runs out: stop and ask the user. | M0 | AR3 (F3) | 3 |
| M3 | **Contract.** The OpenAPI document and the socket message spec (the auth and socket parts reflect the spike results); a test ties routes to the document; typed errors, pagination style, `/v1`, CORS allow-list; the TypeScript types file is generated; response validation against the document runs inside the shared integration-test helper for every call. | M0, M1, M2 | AR1 | 3 |
| M4 | **Accounts, sessions and permission module.** Operator bootstrap by CLI (safe when two run at once), sign-in, sign-out and sign-out everywhere, in-memory sign-in throttle per identifier-and-address pair and per address, Google link/unlink, no sign-up route; the single permission module including the order of checks (permission, deleted, purged) for REST and the socket; a route-declares-permission test and per-path denial tests, including a cookie-borne token being refused. | M2, M3 | AR3, AR4 | 4 |
| M5 | **Metadata sync.** Notes with versions and idempotency keys, global change log and a commit-order-safe cursor (the concurrency test uses many parallel writers with deliberately delayed commits and a reader between them), tombstones, last-write-wins, the 5-device scripted test; the measured propagation time is recorded and compared with the 5 s requirement. | M4 | AR5 | 4 |
| M6a | **Body sync, core.** Append-only Yjs update log, the live socket (first-message auth with a pre-auth timeout and a connection cap, permission on connect and per batch, close on session end), state exchange for reconnects, the relay, and the two-client harness with a fake network showing convergence. | M1, M4, M5 | AR6.AC1-AC3 | 5 |
| M6b | **Body sync, limits and compaction.** Size and rate limits (a malformed message closes only that socket), compaction using the S1 result, and the reconnect-storm test. | M6a | AR6.AC4-AC6 | 4 |
| M7 | **Delete and notices.** Soft delete, owner restore, delete now, the purge job with an injected clock (purge, restore and an incoming update on the same note are serialized by a per-note lock; no extra purge brakes, risk RI18 in the design), recovered copy for an edit to a deleted note, guest-upload id conflict, in-app notices (list, mark read, owner-only), minimum app version. | M5, M6a | AR7, AR8 | 3 |
| M8 | **Safety and evidence.** Clean shutdown and write-consistency tests (fault injection between statements plus a container kill), the TLS-terminating proxy in a separate compose profile with a plain-HTTP refusal test, recorded measurements, secrets only from env, final documentation. | M6b, M7 | AR9, AR2.AC5 | 2 |

Total about 34 focused working days against the ROADMAP estimate of 4 to 5 weeks (20 to 25 days). That is above the estimate and is stated as risk PR11. No acceptance criterion is cut silently: any cut goes back to clarify with the user. The only pre-agreed trimming is documentation and the optional TLS profile polish.

## Risks
| ID | Risk | L / I | Mitigation | Accepted by user? |
|----|------|-------|------------|-------------------|
| PR1 | Pure-Go Yjs port differs from real editor updates or is too slow on a large note | M / H | Spike S1 first on real P1 data; claim of byte compatibility is tested, not trusted; no go means stop and ask; plain text and compaction stay behind one Go interface so the port can be replaced | Fallback decided: stop and ask |
| PR2 | Authboss cannot serve a bearer-token JSON API or lets an unknown Google identity create an account (breaks BR1) | M / H | Spike S2 first; link-only is a test; conditions 1 to 4 in 02-options Decision; cannot be met without forking: stop and ask | Fallback decided: stop and ask |
| PR3 | Security-sensitive glue (sessions, token hashing, rate limits) is wrong | M / H | Mandatory critique on plan and design, independent review per task, negative tests for every route, protected area respected | No: mitigated, residual risk stated at verify |
| PR4 | Change-log cursor skips rows under concurrent commits (RI7) | M / H | Design chooses a commit-order-safe approach; concurrency test with many parallel writers | No |
| PR5 | Permission check missing on one path (data exposure) | M / H | One module; route-declares-permission test; denial tests per path (REST, change log, socket) | No |
| PR6 | Purge or restore corrupts Yjs history or leaves content behind | L-M / H | Tests with a controllable clock; purge removes log and snapshot in one transaction; restore returns text intact | No |
| PR7 | Yjs growth: update log grows before compaction (RI8) | M / M | Compaction policy and per-note size cap; measured in M6; over the cap the client is told | No |
| PR8 | A migration is wrong or edited after it was applied | L / H | Versioned SQL migrations, an immutability check, local data is disposable | No |
| PR9 | Contract drifts between the Go server and the TypeScript app (RI18) | M / M | Contract first, generated types, a contract test | No |
| PR10 | The Windows PC makes Docker or Go slow or unreliable (memory, long paths; earlier runs lost background jobs to low memory) | M / M | Keep the compose stack small (Postgres plus the server plus one proxy); run heavy tests one at a time; no background restarts without the user | No |
| PR11 | Time overrun: the milestone sizes add up to about 34 working days against the ROADMAP estimate of 4-5 weeks | H / M | Spikes first; sizes re-estimated in tasks; nothing is cut silently, any cut of an acceptance criterion goes back to clarify; the user sees the estimate now | Pending: the user sees it at this plan |
| PR14 | Account takeover through Google email matching, or lockout of the owner through the sign-in rate limit | M / H | Negative OAuth tests (S2 and AR3.AC6); limits per account and per address plus an operator unlock command | No |
| PR15 | Purge runs wrongly (clock jump) or races a restore or an update | L-M / H | Injected clock in tests, database time in production, per-note serialization, audit line per purge, a table-driven race test; a wrong host clock is checked with the host in P3b | No |
| PR12 | Encryption at rest cannot be shown locally | H / L | User accepted: recorded as pending until the P3b host | Yes (OQ3, 2026-11-04) |
| PR13 | OAuth tested only with a fake provider; real Google settings untested | M / L | Documented as untested until a real client id exists; no credentials in the repository | Pending: user accepts at verify |

## Rollout and rollback
- **Rollout:** local only. `docker compose up` on the developer PC. Nothing is deployed and nothing is exposed beyond localhost; the compose file binds ports to 127.0.0.1. Production hosting is P3b/P9.
- **Rollback:** stop the stack and remove its containers and volume. Migrations are only added, never edited; a bad migration is fixed by a new one. Local data is disposable (tests use throwaway databases). The P1 dev server is archived first into `docs/vibebuild/p3a-api/p1-reference/` (source copy, message shape, fixtures) and only then deleted, so it can be restored by copying it back (no repository exists to revert). The P1 editor demo works offline without it.

## Definition of done
| AC | Verified by |
|----|-------------|
| AR1.AC1 | Go test: router routes equal OpenAPI paths and the socket spec exists |
| AR1.AC2 | Command generates the TS types; contract test fails on a deliberate mismatch |
| AR1.AC3 | Tests: bearer works, token in a URL query is refused, socket token in first message |
| AR1.AC4 | CORS test with a listed and an unlisted origin |
| AR1.AC5 | Table test over error paths and a pagination test |
| AR2.AC1 | Command: `docker compose up`, health ready only with the database; recorded output |
| AR2.AC2 | Commands: format check, vet, unit and integration tests; CI file reviewed (unproven in CI) |
| AR2.AC3 | Secret scan; `.env.example` has names only |
| AR2.AC4 | Check: `apps/server` removed, `pnpm test`, `typecheck`, `lint` still pass |
| AR2.AC5 | Test that detects an edited applied migration (built with the first migration in M0) |
| AR3.AC1 | Test: no sign-up route; bootstrap works once, is refused when accounts exist, and two simultaneous bootstraps create one account |
| AR3.AC2 | Tests: generic error, rate limit |
| AR3.AC3 | Tests: hashes only in the database, revoked token rejected on API and socket |
| AR3.AC4 | Test over every route with no token |
| AR3.AC5 | Tests: email and username sign-in, same generic error |
| AR3.AC6 | Tests with a fake Google provider: linked ok, verified-email match ok, unknown refused with nothing created; negatives: unverified email, wrong issuer or audience, missing or replayed state, wrong PKCE verifier, changed email |
| AR3.AC7 | Tests: link, unlink, last method protected, no provider tokens stored, secret only from env |
| AR4.AC1 | Review plus tests that call every path through the module |
| AR4.AC2 | Denial tests for REST, change log and socket; no existence leak |
| AR4.AC3 | Test that fails if a route lacks a declared permission |
| AR5.AC1 | Idempotency replay test |
| AR5.AC2 | Concurrency test of the cursor |
| AR5.AC3 | Two-device last-write test with a stale version |
| AR5.AC4 | Scripted 5-device test |
| AR5.AC5 | Numbers recorded from the 5-device test and compared with the requirement (under 5 s) |
| AR5.AC6 | Tombstone test |
| AR6.AC1 | Test: log stored, relay without parsing |
| AR6.AC2 | Two-client harness: offline edits converge |
| AR6.AC3 | Socket tests: first-message auth, per-batch permission, close on revoke |
| AR6.AC4 | Tests: oversized and malformed messages close that socket only |
| AR6.AC5 | Spike report and compaction round-trip test; go/no-go recorded |
| AR6.AC6 | Scripted reconnect-storm test |
| AR7.AC1 | Test: soft delete and owner-only restore with text intact |
| AR7.AC2 | Test with a controllable clock: purge after 30 days |
| AR7.AC3 | Test: delete now |
| AR7.AC4 | Tests: edit to a deleted note gives a recovered copy and a notice; edit to a purged note; order permission, deleted, purged on REST and socket; purge racing restore or an update |
| AR7.AC5 | Test: id conflict reveals nothing |
| AR8.AC1 | Notice tests |
| AR8.AC2 | Test: old version gets upgrade-required, health reachable |
| AR9.AC1 | Test: log output has no content, tokens or passwords |
| AR9.AC2 | Test: startup fails clearly when a secret is missing |
| AR9.AC3 | Tests: clean shutdown; fault injection between the statements of a multi-row write; a container kill during a write loop (if the container kill proves flaky on Windows, the wording goes to clarify, it is not weakened here) |
| AR9.AC4 | Check: TLS proxy refuses or redirects plain HTTP; at-rest recorded as pending |

## Environment and access
- Needs: Go 1.26.4, Docker 29.4.1, Postgres container image, free local ports (the compose file uses 127.0.0.1 only), the existing pnpm workspace for the TypeScript types and the P1 fixtures.
- Must not be touched: `.env*` files (never read or commit), applied migrations, the shared CRDT schema without a version bump, any real note, account or credential; no real Google client id is used.
- No paid service; no git repository and no CI run are available (CI stays unproven).
- Process-level limits: heavy jobs one at a time; killed background jobs are not restarted without the user.
