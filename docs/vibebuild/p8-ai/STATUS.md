topic: p8-ai
track: risky
scope: feature
roadmap.phase: P8
status: built, provider open (the user adds it)
phase: done
workflow: design.md → inline build, ledger in progress.md (autonomous, 2026-11-21)
commit_per_task: no
gate.build: done 2026-11-21 (6/6 tasks)
final.review: self-review

## Outcome
Summaries of a note and questions about notes, behind a pluggable `ai.Provider`. The server gates
every request on consent (versioned notice) and an atomic per-user daily cap, sends only notes the
user can read (each one authorized; deleted and unreadable ones never leave the database), treats
note text as data in a fixed prompt, and bounds the context with a visible "shortened" flag. The app
picks the notes from its own search, explains every failure (off, offline, cap, unavailable) and shows
answers as plain text. Off by default: `AI_PROVIDER` unset.

## Open (needs the user)
- Choose and add the provider (one file + one registry case; see apps/api/README.md "AI answers").
- Confirm the consent wording (RI10) and the caps.
- Phone checks.
