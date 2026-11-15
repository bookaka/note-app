# Critique: p3a-api (plan)
Status: resolved

## Round 1 (2026-11-04)
Two independent reviewers read `03-plan.md` v1 with the requirements, options and architecture. I checked each finding against the files.

### Skeptic
BLOCKERS: (1) deleting the P1 dev server in M0 is irreversible with no repository, and it is the reference for the message shape; (2) the spike go/no-go criteria are undefined; (3) the contract milestone runs before the auth spike, so the auth part of the contract may change; (4) the Google link test is fake-provider only, with no negative tests for `email_verified=false`, a different issuer, or a replayed or missing state or PKCE verifier (account-takeover path).
CONCERNS: cursor test must delay commits and name the purge interaction; purge needs a clock-jump guard and race rules; log redaction and the migration check must exist from M0; DoD gaps (bootstrap race, AR4.AC1 only by review, no threshold on the 5 s row, kill method, cookie-token refusal, notice permission); sign-in rate limit could lock out the owner; token and session details unspecified; socket needs a pre-auth timeout and connection cap; Windows test-container fallback; Go and Docker version check.
SURVIVED: spikes before dependent code with stop-and-ask fallbacks; BR1 covered; every AC in the DoD; scope matches the Non-goals; localhost-only rollout with add-only migrations; one permission module; protected areas listed.

### Pragmatist
BLOCKERS: (B1) same as Skeptic 1; (B2) the migration-immutability check sits in M8 but migrations start in M0; (B3) the cut line in PR11 contradicts the scope and there is no per-milestone size against the 4-5 week estimate.
CONCERNS: kill-during-write via SIGKILL is flaky on Windows Docker (fault injection is cheaper); TLS proxy should be small and in an optional compose profile; M6 is too big (split); contract first vs the spikes; S2 will likely be thrown away (timebox it, make it the seed of M4); the contract test must run inside the shared integration helper; CI file at most an hour; the 5 s measurement is nearly vacuous locally (record numbers only); CORS work stays minimal; the check order (permission, deleted, purged) belongs in the permission module.
SURVIVED: spikes first; scope boundaries; one permission module with a route test; local rollout; cursor test is necessary; milestone dependencies; every AC has a verification; fake-provider OAuth and at-rest deferral are realistic.

### Verdict
BLOCKERS:
- [x] B1 Deleting the P1 server first, with no way back (both reviewers). Valid. Resolved: M0 first copies `apps/server` and writes the P1 message shape and handshake into `docs/vibebuild/p3a-api/p1-reference/` (a source archive plus a protocol note and fixtures); only then is the server deleted.
- [x] B2 Spike go/no-go criteria undefined. Valid. Resolved: measurable pass criteria for S1 and S2 are now in the plan, and both spikes are entry gates for the milestones that depend on them. The numbers are my proposed defaults; the user can change them.
- [x] B3 Contract before the auth spike. Valid. Resolved: the spikes now run before the contract milestone.
- [x] B4 No negative OAuth tests. Valid. Resolved: AR3.AC6 and the S2 criteria require negative tests for unverified email, wrong issuer or audience, missing or replayed state, wrong PKCE verifier, and a changed email.
- [x] B5 Migration-immutability check placed too late. Valid. Resolved: it lands with the first migration in M0.
- [x] B6 The PR11 cut line contradicts the scope and there are no sizes. Valid. Resolved: every milestone has a rough size, the total is stated against the ROADMAP estimate, and no acceptance criterion is cut silently: a cut goes back to clarify.
CONCERNS (handled in plan v2 unless marked):
- [x] C1 M6 split into M6a (log, socket, relay, convergence) and M6b (limits, compaction, storm).
- [x] C2 Log redaction and the pre-auth socket timeout and connection cap added early; rate limit is per account and per address with an operator unlock command.
- [x] C3 Cursor test spec, purge guards and race rules, token and session decisions moved into the design brief as named design inputs.
- [x] C4 TLS proxy is a separate compose profile; test databases fall back to one shared container with a database per test.
- [x] C5 S2 is timeboxed and its code seeds M4.
- [x] C6 Contract validation runs inside the shared integration-test helper for every call.
- [ ] C7 Kill-during-write: SIGKILL on Windows Docker may be flaky. Kept as written in AR9.AC3; the design will use fault injection plus a container kill and a graceful-shutdown test. If the container kill proves flaky, the requirement wording goes to clarify; I did not weaken the requirement myself.
- Accepted as stated: CI file is minimal and unproven; the 5 s row records numbers and checks the requirement threshold (under 5 s); CORS stays minimal.
SURVIVED: see both lists above.

## Summary (for the plan)
Blockers found 6, resolved 6. Concerns 7 handled, 1 open (C7, kept as written, may return to clarify). Held up: spikes-first with stop-and-ask, scope boundaries, the single permission module, local-only add-only rollout.
