# Verification: p1-editor-spike
Date: 2026-11-04. Outcome: **PASSED WITH ACCEPTED RISKS**. The user chose to skip all device tests for now (phone and dictation) and to continue with other work. Nothing below was run on a real phone.

## Fresh run (this session)
- `pnpm test`: 66 tests passed in 12 files.
- `pnpm typecheck`: clean. `pnpm lint` (ESLint + Prettier): clean. `pnpm secret-scan`: no findings.

## Acceptance criteria
| AC | Result | Evidence |
|----|--------|----------|
| FR1.AC1 workspace layout, one install command | PASS | apps/mobile, apps/server, packages/shared; `pnpm install` |
| FR1.AC2 lint, typecheck, tests pass | PASS | fresh run above |
| FR1.AC3 CI runs the checks and fails on a planted secret | UNPROVEN | workflow and secret-scan tests exist; never run in CI (no repository) |
| FR1.AC4 no real secret or `.env` committed | PASS | secret scan clean; `.env.example` has names only (no repository to commit to) |
| FR2.AC1 formatting kept after reload | PASS (emulator) | `manual-checks.md`; unit round trip |
| FR2.AC2 image kept after reload | PASS (emulator) | `manual-checks.md` |
| FR2.AC3 100k note editable | PASS (emulator) | 105,939 chars in 255 ms |
| FR2.AC4 Vietnamese Telex/VNI typing | NOT RUN, ACCEPTED RISK | needs phone |
| FR3.AC1 two devices, same paragraph, online | PARTIAL | server-merge test; no two real instances |
| FR3.AC2 offline on two devices, then merge | PARTIAL | tests plus an emulator offline edit read by a scripted client; no two real instances |
| FR3.AC3 kill while offline keeps edits | PASS (emulator) | `manual-checks.md` |
| FR3.AC4 server down at reconnect, app retries | PASS | `sync-client` tests |
| FR4.AC1-AC3 dictation | NOT RUN, ACCEPTED RISK | insertion tested in unit tests only; speech module needs a development build |
| FR5.AC1 report with evidence | PASS | `go-no-go.md` (conditional go) |
| FR5.AC2 measured facts, iOS untested | PASS | `go-no-go.md`; OS-recognizer audio behavior not observable yet |
| FR5.AC3 stop and ask on conditional go | PASS | user decided to accept and continue |

## Accepted risks (carried forward)
1. Vietnamese composing input on a real phone is unproven. Run it before P2 builds on the editor; if it fails, editor B (T14) is the fallback.
2. Two-real-device merge and dictation are unproven. Dictation needs a development build (T8-I2, T13-I1).
3. iOS and CI are unproven.
4. T9, T11 and T13 had no independent review.

Open tasks T10, T12, T13, T14 stay in `05-tasks.md` as deferred by the user.
