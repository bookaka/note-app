# Critique: project-plan (design)
Status: resolved

## Round on design v3 (2026-11-03; older round 1 on v2 is below)
### Verdict (both reviewers' findings checked against 04-design.md v3, 01-requirements.md v6, 03-plan.md v4)
BLOCKERS:
- [x] B1 Offline edits to a purged note had no rule. Design v4 states the order (permission, deleted, purged) and "save as new note".
- [x] B2 Removal wipe depended on a notice with an expiry. Removal now travels through the change log plus an id reconcile at each full sync; notices only explain.
- [x] B3 Decisions had no requirement and labels clashed. User approved recording them: requirements v7 adds BR16, BR17, R5.AC8, R5.AC9, US22; design uses TD1 and TD2; plan v5 maps the new ACs.
- [x] B4 Account limit vs joining a second team and races. User approved: BR15 counts accounts only; check and consume in one transaction.
- [x] B5 (Pragmatist) Risk rows said "verify" without a fallback: fallbacks added to RI4, RI5, RI8, RI9.
CONCERNS handled in design v4: change-log rows for shares and revokes; delete/restore/purge effects on shares, attachments and AI; named audit log with a replay script and a retention risk; wipe includes attachment cache and warns on sign-out; dropped v2 details restored (hashed invites, conflict for foreign ids, size and rate limits, upload policy, AI no auto-load); auth gaps (reset, session revocation, tokens not in URLs); team ownership edges and operator removal; BR/AC-level traceability; phase map removed (see plan); dropped "daily versions" and numeric details.
KEPT AS TRADE-OFFS: live socket in P3a (one transport and permission path from the start; cost accepted); multi-owner teams (user decision TD2).
OPEN: RI10 manipulation by a shared note is accepted and must be confirmed with the user in P8.
SURVIVED: Option B hybrid; one permission module; server-assigned versions; recovered copy; no push (accepted); no-tools AI; single instance; the plan's counts.

## Round 1 on design v2
BLOCKERS (all fixed then): body sync for non-open notes, pull cursor, revocation wipe and notices, team model, pre-login adoption, edit-restores-delete. See design v2 history.
