# Critique: project-plan (plan)
Status: resolved

## Round on plan v3 (2026-11-03; older round 1 on v2 is below)
### Verdict (both reviewers' findings checked against 03-plan.md v3, 01-requirements.md v6, PROJECT.md)
BLOCKERS:
- [x] B1 Tracks vs risk signals: P1/P2 exceptions were approved by the user but undocumented, and the "D1" label collided with requirements D1. The plan now states the approvals; P6 is risky (user decision); P7 standard is an approved exception.
- [x] B2 "Optional" vs scope: user-approved (D2) but unclear. Scope now defines optional as "not needed for the first release; deferred, not dropped"; the first-release total is separate.
- [x] B3 P7 data flow: SPEECH_API_KEY removed; dictation uses the platform recognizer; consent notice and risk row added; to verify in P7.
- [x] B4 P3 too big: split into P3a (single-user sync) and P3b (teams, invites, limits, backups and drill) by user decision.
- [x] B5 Notification mechanism: in-app notices at next sync (user decision); push is a later optional phase.
CONCERNS handled: expand/contract migrations and build-withdrawal rule; restore drill uses an audit log outside the database; P3a builds the WebSocket transport, P5 adds presence, reconnect and a revoke-mid-edit test; P8 no longer depends on P7; P1 stops and asks on no-go, and checks image embedding and Vietnamese dictation; secret scan in CI from P1; R5.AC7 DoD completed; AI plain-text extraction in P8; staging made optional; team use from the end of P3a; stale text in requirements fixed.
OPEN (for design): team removal and ownership edge cases need a user decision before P4.
SURVIVED: totals recomputed (counts and week sums); every AC has a DoD row; Option B and T-A respected; account and team limits are plain server rules.

## Round 1 (2026-11-03)
### Skeptic
Blockers: invite/sign-up undefined (R5.AC1); revocation vs offline copy not verifiable (R5.AC3); P3 sync before P4 permissions (deny-by-default missing); local schema built before sync needs (UUIDs, versions, outbox, adoption of pre-login notes).
Concerns: DoD gaps (R1.AC4, R2.AC2, R6.AC7, R7.AC2); Vietnamese search test; missing risks (Yjs growth, soft-delete vs CRDT, prompt injection, auth brute force, push tokens, store lead time); rollback of CRDT protocol; RPO/RTO; restore drill too late; measurement too late; clock/ordering and delete-vs-edit; provisional P1 schema.

### Pragmatist
Blockers: P9 under-specified and a catch-all; P1 has no fallback or timebox; plan introduced a non-goal not in requirements.
Concerns: too many risky phases; P3 overloaded; dashboards/health checks and Maestro/80% coverage not tied to requirements; staging + old-protocol support heavy for 10 users; P9 depends on P8 though additive phases are droppable; backups should be provider-managed.

### Verdict (all findings verified against 03-plan.md and 01-requirements.md)
BLOCKERS:
- [x] B1 Account creation undefined. User decided invite-only; R5.AC1 amended, plan P3 and DoD updated.
- [x] B2 Revocation rule not verifiable. User decided: server rejects at once, app deletes the local copy at next sync; R5.AC3 amended, P4 and DoD updated.
- [x] B3 Deny-by-default missing. P3 now creates an owner-only permission module used by every path; P1 dev server is provisional.
- [x] B4 Local schema. P2 schema now includes UUIDs, versions, tombstones, outbox; adoption of pre-login notes defined in design.
- [x] B5 P9 catch-all. Measured targets moved to exit gates in P3 and P5; P9 reduced to release and made standard.
- [x] B6 P1 fallback. Timebox and plain-text-on-Yjs fallback added.
- [x] B7 Invented non-goal. Removed from plan Scope; billing recorded under Open items.
CONCERNS (kept for design or accepted by the plan):
- [ ] C1 P3 is large; the run may split it. Not split now (tracked in P3 risk list).
- [ ] C2 Six phases stay `risky`: P1, P3, P4, P5, P8 (P9 downgraded). The user can downgrade a phase run's track later.
- [ ] C3 Optional items (Maestro, 80% coverage, cost dashboard, sync health check, staging tier) listed as optional.
- [ ] C4 Design to decide: delete-vs-edit rule, server-assigned versions, Yjs compaction, injection defenses, push notifications, offline and attachment limits.
- [ ] C5 Backups: provider-managed, up to one day loss accepted unless the user says otherwise.
SURVIVED:
- Option B and its trade-offs; spike-first ordering; P2 local-first before server; AI after permissions; every AC has a row in the DoD; secrets handling; migrations before promoting the server.
