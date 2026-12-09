topic: p4-sharing
track: risky
scope: feature
roadmap.phase: P4
status: built (phone checks open)
phase: done
workflow: design.md → inline build, ledger in progress.md (autonomous, 2026-11-20)
commit_per_task: no (working agreement: no commits)
gate.design: decided autonomously (user review later)
gate.build: done 2026-11-20 (11/11 tasks)
final.review: self-review

## Outcome
Owners share a note with members of a team they both belong to; recipients read and edit its text
and title, see it marked "shared with you", and can leave it. Only the owner shares, revokes, moves,
tags, deletes, restores or purges. Access ends at once on the server (HTTP, body sync and the live
socket) when the owner revokes, the recipient leaves, either leaves or is removed from the team, the
team is deleted or an account is removed; the recipient's devices get a `revoked` feed row and wipe
the copy and its queued edits with a warning. A deleted shared note leaves recipients' devices and
comes back on restore; an edit that reaches it becomes the recipient's recovered copy and a notice
for the owner. Removing a member or leaving a team shows how many shares will end first.

## Accepted risks / open
- App screens not run on an emulator or phone; Docker unverified (P3b).
- Self-review only.

## Follow-ups for P5
- Presence on shared notes; reconnect after suspend; the 2 s live gate.
- Show the owner's email on shared notes.
