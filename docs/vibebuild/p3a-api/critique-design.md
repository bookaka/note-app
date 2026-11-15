# Critique: p3a-api (design)
Status: resolved

## Round 1 (2026-11-04)
Two independent reviewers read `04-design.md` v1 with the requirements, options, plan and architecture. I checked each finding against the design text and the P1 code.

### Skeptic
BLOCKERS: (1) deleting change-log rows on purge leaves no retention or "cursor too old" rule; (2) the counter-row guarantee depends on every writer going through one function, with no mechanical guard; (3) the purge and `purged_notes` handling leaves open what happens when a purged id is created again, and ids leak existence slightly; (4) Authboss is load-bearing with five unverified hypotheses and no pre-approved fallback; (5) socket session validity relies on a 30 s sweep while AR3.AC3 says "at once".
CONCERNS: owner lockout by an attacker through the per-account throttle; login timing and ambiguous email/username; Google email-link takeover and an interceptable exchange code; socket send queues, unauthenticated slots, relay-before-commit, oversize behaviour; compaction consistency, restart and quarantine; idempotency races and replay after purge; purge leaves content in idempotency responses and physical copies; two devices create two recovered copies; schema gaps (indexes, FKs, lock upgrade `FOR SHARE` to update); Docker details (listen address, ports, caps, migrate on start); the audit log of architecture v5; traceability wording gaps.
SURVIVED: counter-row ordering for writers that use it, `Granted` plus route helper, the order of checks, token design, bearer-only, CLI bootstrap, per-note advisory lock, the Engine interface with the stop-and-ask fallback.

### Pragmatist
BLOCKERS: (1) 37 working days against the roadmap; (2) the `FOR SHARE` then update path in the permission module can deadlock; (3) purge brakes, `job_state` and `purge-now` are unrequested scope; (4) the AR6.AC1 wording conflict is left open.
CONCERNS: the REST body endpoints may belong to P3a-app; the admin CLI is wider than needed; the throttle, session and socket rules exceed the criteria; Authboss is the biggest schedule risk, so ask now; the table count can shrink; the test load is heavy for this PC; `lock_timeout` must live in the transaction helper; `GET /notes` partly duplicates `/changes`.
SURVIVED: counter-row change log, `Granted` and the route walk, response validation in the test helper, library choices, the Engine interface with a fallback, one shared Postgres container, bearer-only, the recovered-copy design, the `tls` profile.

### Verdict
BLOCKERS:
- [x] B1 Purge deleted change-log rows without a retention rule (Skeptic 1). Valid. Resolved: change-log rows carry no content and are never deleted; purge appends a `purged` row; a pruning rule is deferred with a "full resync" note.
- [x] B2 No mechanical guard for `appendChange` (Skeptic 2). Valid. Resolved: one `appendChange` function plus an insert trigger that rejects a wrong `seq`; tests cover rollback, purge and recovered-copy writers.
- [x] B3 Purged-id reuse and existence leak (Skeptic 3). Valid. Resolved: a purged note keeps a blanked row (no extra table), creating a purged id answers `id_unavailable`; timing leak accepted as RI17.
- [x] B4 Authboss fallback (Skeptic 4, Pragmatist concern 4). Valid. Resolved: asked the user; fallback pre-approved (x/oauth2 + go-oidc for Google, Authboss for passwords).
- [x] B5 Socket session end "at once" (Skeptic 5). Valid. Resolved: the hub closes sockets immediately on logout, logout-all and password reset; every frame re-validates the session (1 s cache); the sweep is dropped.
- [x] B6 Deadlock from `FOR SHARE` then update (Pragmatist 2, Skeptic C10). Valid. Resolved: advisory lock first, then `FOR UPDATE` on write actions.
- [x] B7 Purge brakes and extra CLI are unrequested (Pragmatist 3). Valid for the brakes and `job_state`; the Skeptic's counter-view (floors) is moot once the brakes are gone. Resolved: removed; `now` is a parameter; clock risk recorded as RI18 and accepted by the user at verify.
- [x] B8 AR6.AC1 wording (Pragmatist 4, Skeptic C13). Valid. Resolved: asked the user; validate on append; AR6.AC1 reworded.
- [x] B9 Schedule (Pragmatist 1). Partly valid. Resolved: the cuts above reduce the plan to about 34 days; it is still above the 4-5 week roadmap and is shown to the user as RI15 (not accepted on their behalf).
CONCERNS (handled in design v2 unless marked):
- [x] C1 Owner lockout: throttle per identifier-and-address pair and per address, in memory; trusted proxies; dummy hash against timing; `@` check on usernames.
- [x] C2 Google: nonce, issuer, audience, `email_verified`; exchange needs the app's PKCE verifier.
- [x] C3 Socket: bounded send queue, unauthenticated cap per address, relay after commit, oversize replies `rejected`, access loss unfollows (AR6.AC3 reworded with the user's yes).
- [x] C4 Compaction: consistent reads, queue rebuilt at startup, `compaction_blocked_at`.
- [x] C5 Idempotency: canonical hash, concurrent requests wait then replay, rows deleted on purge.
- [x] C6 Recovered copy dedupe key; purge honesty about physical copies (RI19); P4 flag (RI20).
- [x] C7 Docker: listen address, ports, caps, read-only filesystem, migrate flag, proxy profile test.
- [x] C8 Audit lines to stdout (architecture v5), tables merged or removed (throttle, login codes, purged ids, job state, checksum table), CLI reduced to bootstrap and reset-password, kill test run once.
- [ ] C9 REST body endpoints (`GET /doc`, `POST /updates`) kept: architecture v5 needs background body sync for all notes, and the same service serves the socket. Pragmatist's cut declined with that reason; they add two endpoints and no new logic.
- [ ] C10 `GET /notes` kept for the first full sync; replaying the whole change log from zero would be slower and gives no benefit at this size.
SURVIVED: see both lists above.

## Summary (for the design)
Blockers found 9, resolved 9 (one user question round: three answers). Concerns: 8 handled, 2 declined with reasons. Held up: counter-row change log (now guarded), `Granted` + route helper, bearer-only auth, per-note lock, Engine interface with stop-and-ask fallback.
