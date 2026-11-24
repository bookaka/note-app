topic: p5-live
track: risky
scope: feature
roadmap.phase: P5
status: built (phone checks open)
phase: done
workflow: design.md → inline build, ledger in progress.md (autonomous, 2026-11-20)
commit_per_task: no
gate.build: done 2026-11-20 (6/6 tasks)
final.review: self-review

## Outcome
Two people with a shared note open see each other's edits live (measured: median 31 ms end to end
locally, gate 2 s), concurrent typing loses nothing, the editor shows who else has the note open,
the app drops its socket in the background and reconnects at once when it returns (with a heartbeat
for silently dead connections), and a revoke mid-edit stops the recipient at once.

## Open
- Phone checks: background/foreground on a real device, mobile-network latency, presence line.
- Self-review only.
