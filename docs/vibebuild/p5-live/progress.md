# P5 progress ledger

Spec: docs/vibebuild/p5-live/design.md. Inline, autonomous. No git commits. Environment as in P3b/P4.

## Tasks
| # | Task | State |
|---|------|-------|
| 1 | Hub presence: present set after a successful sync, per-person list, frames only with 2+ people, email lookup at sign-in | done |
| 2 | live-protocol.md: presence frame, relaying to shared recipients, ping advice, reconnect after background | done |
| 3 | Go tests: presence (refused socket never listed, second device, leave), latency gate | done |
| 4 | App LiveClient: presence, suspend/resume, heartbeat (25 s ping, 10 s dead), reopen with the current state vector | done |
| 5 | App: AppState → suspend/resume; "Also here: …" line in the note screen; vi/en | done |
| 6 | End-to-end (real server, app clients): presence, 2 s gate, concurrent typing, revoke mid-edit | done |

## Measurements (2026-11-20, this PC, server and Postgres local)
- Server side (Go, 100 updates at 20/s from owner to recipient): median 3.6 ms, p95 7.3 ms, max 20 ms.
- End to end (app LiveClient on Node ↔ real server, 20 edits, includes ~25 ms polling granularity of
  the check): median 31 ms, max 41 ms. Gate: 2 000 ms. A phone on a mobile network adds its round
  trip (typically 50-300 ms); re-measure on the phone in P9 as the plan says.

## Evidence
- Go: every package passes with the integration tag (incl. the new presence, latency and P4 revoke
  live tests); vet and gofmt clean.
- JS: `pnpm test` 296 passed; `pnpm sync:e2e` 19 passed (2 new: co-editing with presence, the gate
  and concurrent typing; revoke mid-edit); typecheck, lint, secret scan clean.

## Deviations
- First latency run sent 100 updates as fast as possible and hit the 50 frames/s socket limit (the
  server closed the writer with 4006, as designed); the test now types at 20 updates a second.

## Not verified
- Suspend/resume and the heartbeat on a real phone (unit-tested with fake sockets and timers only).
- The presence line in the editor on a device.
