topic: p6-attachments
track: risky
scope: feature
roadmap.phase: P6
status: built (phone checks open)
phase: done
workflow: design.md → inline build, ledger in progress.md (autonomous, 2026-11-20)
commit_per_task: no
gate.build: done 2026-11-20 (9/9 tasks)
final.review: self-review

## Outcome
Notes hold images (shown in the text) and files (chips that open with another app). Adding one works
offline and uploads once the note is on the server. The server sniffs the type, enforces 10 MB for
images and 25 MB for files plus a per-account quota, lets only people who can read the note
download, and deletes attachments with the note (bytes swept once nothing refers to them). A
recipient's recovered copy keeps showing the images.

## Open
- Phone checks (pickers, shrinking, display, opening files); Docker volume.
- Self-review only.
