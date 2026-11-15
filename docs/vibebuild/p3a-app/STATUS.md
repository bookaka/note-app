topic: p3a-app
track: risky
scope: feature
roadmap.phase: P3a-app
status: built (phone checks open)
phase: done
workflow: superpowers (design.md → plan.md → subagent-driven Tasks 1-8, then inline Tasks 9-23 at the user's request; ledger in progress.md)
commit_per_task: no (working agreement: no commits)
gate.design: approved (2026-11-15)
gate.plan: approved (2026-11-15)
gate.build: done 2026-11-15 (23/23 tasks, see progress.md)
final.review: self-review (the user asked to stop spending on agents after Task 8; Tasks 1-8 had a fresh reviewer each)

## Outcome
The app signs in with email and password (JWT access token in memory, rotating refresh token in
secure storage, refresh before expiry and on a 401) and syncs every change with the real Go API:
an outbox pushed in order with idempotency keys, the change feed pulled with a saved cursor, note
bodies sent and fetched as Yjs updates, a live socket for the open note, folders as records on the
server, trash with deleted_with so a binned branch is one item everywhere, notices for edits that
reached a deleted note, guest notes uploaded only after the user agrees, and sign-out that wipes
the account's data. All times are UTC; only display converts to the device's zone.
Evidence: `pnpm test` 272 passed; `pnpm sync:e2e` 17 passed against the real server (R2.AC1: a
note made on one device was on the other after about 2.85 s); Go unit and integration (19
packages) pass; lint, typecheck, secret scan, api:vet, api:fmt-check, api:tls-check clean;
emulator checks in manual-checks.md.

## Accepted risks / open
- Not run on the user's phone; Vietnamese typing with Telex/VNI still untested (open since P1).
- The user's dev compose stack must be rebuilt with `JWT_SIGNING_KEY` set (base64, 32+ bytes);
  starting it migrates the dev database to 0012 and signs everyone out once.
- No independent whole-branch review for Tasks 9-23 (self-review only).
- `pnpm install` / `expo install` exit 1 on pnpm's "ignored build scripts: esbuild" until
  `pnpm approve-builds` (unchanged from earlier phases).

## Follow-ups
- Deferred minors are listed in progress.md (lines "minor (deferred)").
- Production server address (app.json `extra.serverUrl`) is a placeholder until P3b deploys.
