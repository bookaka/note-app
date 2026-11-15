topic: p2-local-notes
track: standard
scope: feature
roadmap.phase: P2
status: built
phase: done
workflow: superpowers (design.md → plan.md → native execution, ledger in progress.md)
commit_per_task: no (working agreement: no commits)
gate.design: approved (2026-11-14)
gate.plan: approved, native execution (2026-11-14)
gate.build: done 2026-11-15 (13/13 tasks, see progress.md)
final.review: self-review, no Critical or Important finding; the five deferred minors were then fixed (progress.md "Fix pass")

## Outcome
Local-first notes in the Expo app, fully offline: create, edit, folder tree (drawer), tags, search
without diacritics (FTS5 on the device, LIKE fallback), trash with 30-day restore, Vietnamese and
English UI, every change recorded in a sync-ready outbox in a guest space.
Evidence: `pnpm test` 171 passed; lint, typecheck, secret scan clean; emulator checks in
manual-checks.md.

## Accepted risks
- Vietnamese typing with Telex/VNI on a real phone is still untested (open since P1); the user chose
  to build P2 and accept the risk.
- No independent review: the final review was a self-review (the user declined independent
  reviews to save cost).
- Expo packages are a patch behind SDK 58 (`expo install --check`); not upgraded in P2.

## Follow-ups for P3a-app
- Server folders API (folders are records of their own in the app; the API has none yet).
- Upload the guest space after consent (R7.AC6); send the outbox and the pending body rows.
- Use the server's note version (`version` stays 0 in P2).
- No deferred minors left (all fixed in the fix pass).
