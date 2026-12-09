topic: p3b-teams
track: risky
scope: feature
roadmap.phase: P3b
status: built (docker and phone checks open)
phase: done
workflow: design.md → inline build, ledger in progress.md (autonomous at the user's request, 2026-11-20)
commit_per_task: no (working agreement: no commits)
gate.design: decided autonomously (user asked for no review, 2026-11-20)
gate.build: done 2026-11-20 (9/9 tasks, see progress.md)
final.review: self-review

## Outcome
Teams on the server and in the app: any signed-in user can create up to 3 teams; owners invite with
single-use codes that expire in 7 days, revoke them, promote and demote, remove members, rename and
delete the team; anyone can leave; a team always keeps an owner. A code creates an account (checked
against the operator's account limit in the same transaction; a refusal keeps the code valid) or adds
an existing account to the team. The operator sets the limit, removes accounts (ownership handed
over), migrates, and replays the audit log after a restore. `pnpm db:backup` and
`pnpm db:restore-drill` take and prove a backup.

## Accepted risks / open
- Docker did not start on this PC: compose-specific parts are unverified (progress.md "Not verified").
- App screens not run on an emulator or phone (Vietnamese typing on a real phone still open since P1).
- Production hosting, encryption at rest and off-site backup storage need the user's choice (they cost
  money and publish a service).
- Self-review only.

## Follow-ups for P4
- Revoke shares in both directions inside `teams.Remove`, `teams.Delete` and the operator removal
  (marked in the code); the "affected shares" preview before a removal.
- Share rows in the change feed.
