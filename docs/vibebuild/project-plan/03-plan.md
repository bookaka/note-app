# Plan: note (whole project)
Inputs: 01-requirements.md v7, 02-options.md v3 (Decision 1: Option B Hybrid; Decision 2: T-A per-note sharing). Version 5 (v4 after critique of v3: P3 split, tracks, notifications; v5 adds R5.AC8, R5.AC9 and the BR15 clarification from requirements v7 to P3b, P4 and the definition of done).

## Approach
Option B (Hybrid). The note body is a Yjs document per note (rich text, offline merge, co-editing). All other data (note list, folders, tags, teams, sharing, accounts, soft-delete) is server-authoritative relational data in Postgres, synced by versioned pull/push with a local outbox; metadata is fetched by polling a change log (no push), which fits the 5 s target at about 10 users. Sharing is per note (T-A): a note belongs to its owner, and a share adds a specific person from a team both belong to; each share records the team it came through. The server enforces permissions on every request, every WebSocket connection and every AI call. The riskiest assumption (rich-text editor + Yjs working offline on React Native) is proven first.

## Scope
- In: everything in R1 to R7 for iOS and Android, about 10 users in total, Vietnamese and English.
- Out (Non-goals): end-to-end encryption, web and desktop apps in the first release, billing and paid plans, open public sign-up, scale beyond about 10 users, push notifications (notices are in-app, shown at next sync or when the app opens; push can be a later phase).
- "Optional" in the table below means: not needed for the first internal release (P9). The product is not complete until those phases are done, so they are deferred, not dropped. The user approved this on 2026-11-03.

## Phases (work breakdown)
Each phase is its own `feature` run and leaves something usable. "Approved exception" means the user approved a track that differs from the PROJECT.md risk signals (any hit means risky) on 2026-11-03.

| Phase | Goal and deliverable | Scope in / out | Serves | Depends on | Main risks | Effort | Optional | Track and reason |
|-------|----------------------|----------------|--------|------------|------------|--------|----------|------------------|
| P1 | **Foundation and editor spike.** pnpm monorepo, CI (lint, typecheck, tests, secret scan), Expo app with a rich-text editor bound to Yjs; two devices edit the same note offline, reconnect through a minimal dev sync server, no lost edits; dictated text (Vietnamese and English) and an embedded image can be inserted into the editor. Timeboxed. Deliverable: a demo plus a written go/no-go on the editor. **If no-go: stop and ask the user** before the fallback (plain-text editor on Yjs Y.Text, rich text deferred), because that breaks R1.AC4 and needs a requirement decision. The repo skeleton and CI are reviewed lightly; the spike schema and unauthenticated dev server are provisional and are removed or locked down as a named task at the start of P3a. | In: skeleton, spike, CI. Out: accounts, real schema, UI polish | R3.AC3, R4.AC2 (proof), R6.AC1 (feasibility), R1.AC4 (feasibility) | none | Editor runs in a web view; keyboard, dictation or image problems; CRDT choice wrong | M (2-3 weeks) | no | standard: throwaway, no real data. Approved exception |
| P2 | **Local-first notes.** Create, edit, organize (folders/tags), search (Vietnamese diacritics tested) and delete notes fully offline on one device; rich text; large notes stay editable; crash-safe local store; Vietnamese and English UI. Sync-ready schema from the start: UUIDs, version columns, tombstones, outbox table, and a guest space for notes made before sign-in. The schema design gets the offered critique before it is built. Deliverable: a usable single-device note app. | In: local SQLite, editor, search, i18n, local soft-delete. Out: server, sync, images | R1.AC1, AC2, AC4 (rich text), AC5, AC6; R3.AC1, AC4; R7.AC3, AC6 (guest space) | P1 | Local data corruption; later schema changes; Vietnamese search quality | L (4-6 weeks) | no | standard: single device, no server, no merge logic yet. Approved exception |
| P3a | **Accounts and single-user multi-device sync.** Server, Postgres, auth via a library (chosen here); operator bootstrap creates the first account, and there is no open sign-up endpoint; note body sync (background and live transport with permission checks) and metadata sync by polling a change log, with server-assigned versions; soft delete with 30-day owner restore, delete now, recovered copy for edits to deleted notes; in-app notices (used for the owner notice and later for removal); minimum app version that never blocks local notes; adoption prompt and sign-out wipe; TLS and encryption at rest; deny-by-default permission module (owner-only). The team uses this build from the end of P3a. Exit gates: measured 5 s sync and 5 devices. Deliverable: one user, many devices, offline-safe. | In: auth, sync, restore, notices, evidence for TLS and at-rest encryption. Out: teams, invitations, sharing, presence | R2; R3.AC2, AC3, AC5; R5.AC1 (no open sign-up, unauthenticated reads rejected); R7.AC1, AC2, AC3, AC4, AC5, AC6 | P2 | Data loss in sync; auth mistakes; two sync paths drifting; migrations; deletion rules | L (4-5 weeks) | no | risky: auth, migrations, deletion, secrets, infrastructure |
| P3b | **Teams, invitations, limits and operations.** Per-team invitations (7-day expiry, single use), any signed-in user can create teams (3 per user), operator-set account limit (default 10), backups with a restore drill (re-applies revokes and purges from an audit log kept outside the database). Deliverable: a team can be formed safely. | In: teams, invites, limits (account limit counts accounts only, atomic accept), promote/demote owners and the last-owner rule, operator removal of a user, backups and drill. Out: sharing, presence | R5.AC1 (invite flow), AC6, AC7, AC9 (ownership rules); US19 (drill) | P3a | Invitation abuse; account-limit edge cases; backup restore failing | M (2-3 weeks) | no | risky: auth, infrastructure, backups |
| P4 | **Per-note sharing and permissions.** Owner-only sharing with people from a shared team; each share stores its team; revoke; team removal revokes shares that came through that team; leave a shared note; removal notices (in-app); server-side checks on every path, tested incl. revoked pushes and live updates and cross-team cases. Team-removal edge cases are defined in design (see Open items). Deliverable: shared notes (turn-based). | In: share, revoke, removal in both directions with a preview, leave, team deletion, permission tests. Out: live presence | R5.AC2, AC3, AC4, AC5, AC8, AC9 (team deletion) | P3b | Data leak via a missed check; offline copy after revoke; wrong team recorded on a share | M (3-4 weeks) | no | risky: permissions and data exposure |
| P5 | **Real-time co-editing.** Presence, reconnect after the OS suspends the app, conflict-free concurrent edits across the live path (the transport and its permission checks already exist from P3a). Exit gate: measured 2 s update, and a revoke-mid-edit test. Deliverable: live team editing. | In: presence, reconnect, latency gate. Out: comments, cursors beyond presence | R4.AC1, AC2, AC3; R5.AC3 (live path) | P4 | Latency target; WebSocket permission checks; CRDT growth; mobile background suspension | M (2-3 weeks) | no | risky: live CRDT merge and per-message permission checks |
| P6 | **Images and attachments.** Add images and files to notes, offline upload queue, size limits (10 MB images, 25 MB files), permission-checked download, deletion on purge, a permission test for the download path. Deliverable: notes with media. | In: upload, queue, limits, purge. Out: large video, previews for all types | R1.AC4 (media), R7.AC4 (attachments) | P3a, P4 | Storage cost; large files vs sync target; permission leak on files | M (2-3 weeks) | yes | risky: permission-checked download and deletion |
| P7 | **Voice dictation and commands.** Dictation with the platform speech recognizer in Vietnamese and English, commands (create, find, read aloud), microphone flow, offline behavior defined; the consent notice states that the OS recognizer may send audio to its vendor (to verify in this phase). Deliverable: hands-free basic use. | In: dictation, basic commands. Out: AI answers | R6.AC1 to AC5 | P2 | Vietnamese recognition quality; offline recognition availability; audio processed by the OS vendor | M (2-3 weeks) | yes | standard: no server data. Approved exception (exception 3) |
| P8 | **AI answers.** Summaries and typed questions about the user's readable notes (plain-text extraction from Yjs on the server), per-user request and token cap, consent notice, no tools, plain-text output, network-needed message. Deliverable: AI assistant. | In: summarize, ask-about-notes, cap. Out: general chat, training on notes | R6.AC6, AC7, AC8 | P3a, P4 | Leaking other people's notes; prompt injection; cost; privacy of note content sent to a cloud service | M (3-4 weeks) | yes | risky: reads private notes and calls a cloud service |
| P9 | **Release.** Usability check with 3 first-time users, production deploy, internal distribution to the team, short runbook; re-run the P3a and P5 measurements as a regression check. Deliverable: first team release. | In: usability check, release, runbook. Out: public store launch | R1.AC3, release | P1 to P5, plus whichever of P6 to P8 are included | Store/account setup delays (start account setup during P3a) | S (1-2 weeks) | no | standard: release steps, no new data model |

**Totals (counted from the table):** 10 phases. Track: 6 risky (P3a, P3b, P4, P5, P6, P8) and 4 standard (P1, P2, P7, P9). Effort: 1 S (P9), 7 M (P1, P3b, P4, P5, P6, P7, P8), 2 L (P2, P3a). Duration if done one after another by one maintainer: 25 to 36 weeks for all ten phases; 18 to 26 weeks for the first release (P1, P2, P3a, P3b, P4, P5, P9 without the optional P6, P7, P8). Durations are rough opinions, to be replaced after the P1 spike. If capacity allows, P7 can run alongside P3a to P6 once P2 is done; with one person this is nominal.

Build order rationale: P1 proves the hardest assumption before money is spent on the rest. P2 gives a usable app early. P3a to P5 add sync, teams, sharing and live editing in order of risk, and the team can use the app from P3a. P6 to P8 are additive and can follow the first release.

## Risks (project level)
| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Rich-text editor + Yjs does not feel good or work offline on React Native | Medium | High | P1 spike with a go/no-go; on no-go stop and ask before the fallback |
| Lost or corrupted notes through sync or merge bugs | Medium | High | Two-device offline merge tests from P1; backups; soft-delete; local store crash tests (R7.AC3) |
| Permission leak through sharing, WebSocket, files or AI | Medium | High | One server-side permission module used by every path; tests per path; mandatory critique at design; AI reads only through that module |
| Several teams add a permission dimension; a share survives team removal | Medium | High | Each share stores the team it came through; removal revokes by team; cross-team tests in P4 |
| Team removal edge cases (shares the removed user made as owner, owner leaving a team, ownership transfer, team deletion) are undefined | Medium | High | Defined in design with a user decision before P4 starts |
| Invitation chains and team creation grow the user base | Medium | High | Account limit (BR15) and 3 teams per user (R5.AC7) in P3b |
| Revoked user keeps an offline copy | High (inherent) | Medium | R5.AC3: server rejects the user at once; app deletes the local copy at next sync; a device that never syncs again cannot be wiped |
| Delete vs concurrent edit; client clock drift for metadata | Medium | High | Server-assigned versions; edit after delete creates a recovered copy; tests in P3a |
| Notices arrive only at next sync or app open (no push), so the owner or a removed user learns late | High (by design) | Low | Accepted by the user (in-app notices); push is a later optional phase |
| Prompt injection through shared note content into the AI; sending notes to a cloud service | Medium | High | In P8: only the asking user's readable notes in context, notes treated as data, consent and notice, no tools, plain-text output |
| OS speech recognizers may send audio to Apple or Google | Medium | Medium | Consent notice in P7; verify actual behavior then; no separate speech API is used |
| Yjs growth, compaction and upgrades; soft-delete purge vs CRDT doc | Medium | Medium | Compaction policy and purge job tested in P3a; restore brings the Yjs doc back |
| Auth brute force and invite abuse | Medium | High | Rate limits in P3a; invite expiry in P3b |
| Auth library choice or misuse (a candidate, not decided) | Low-Medium | High | Choose in P3a against Expo support; use library defaults; security review |
| Migration breaks the previous server release or old clients | Medium | High | Expand/contract migrations (additive first, destructive later); minimum app version for protocol changes |
| Account/store lead time (Apple Developer, TestFlight; internal builds may expire) | Medium | Low | Start account setup during P3a; verify expiry rules then |
| Two sync paths (CRDT and metadata) drift | Medium | Medium | Note existence has one source of truth in Postgres; one reconcile test |
| AI and hosting cost above "low cost" | Medium | Medium | Per-user cap (R6.AC7); logs; small hosting tier; account limit |
| Vietnamese voice and search quality | Medium | Medium | Test early in P2 and P7 with real Vietnamese text; document limits |
| Scope creep | Medium | Medium | The roadmap phases are the scope; additions need a new requirement |
| Single maintainer capacity | Medium | Medium | Each phase leaves something usable; optional phases can follow the first release |

No risk is accepted on the user's behalf except the one marked as accepted by the user (in-app notices only).

## Rollout and rollback
- **Rollout:** a single production environment (about 10 users) with a pre-migration backup before every migration; a separate staging app is optional and only if cheap. The server is hosted on Fly.io (proposed). App builds go through EAS to internal distribution (TestFlight / Play internal track); the team uses a real build from the end of P3a and gives feedback while later phases are built.
- **Rollback:** server redeploys the previous release; migrations follow expand/contract, so the previous release still works with the new schema for one release. Sync protocol changes ship with a forced app update (minimum supported version) that never blocks access to local notes. Local DB migrations are versioned and forward-only, tested with upgrade fixtures. A broken app build is withdrawn and the minimum version is pointed at the last good build; over-the-air update (EAS Update) is not used in the first release.
- **Data restore:** provider-managed Postgres backups (to be confirmed for the chosen host in P3b) plus a restore drill in P3b, before the team stores real data. The drill re-applies revokes, purges and deletes made after the backup from an audit log kept outside the database (application logs shipped elsewhere) with a small script. Up to one day of loss is accepted unless the user says otherwise. Notes also have the 30-day soft-delete restore window (R7.AC1).
- **Old app builds:** the server enforces a minimum supported app version instead of keeping old protocols alive.

## Definition of done (acceptance criteria to verification)
| AC | Verified by | Phase |
|----|-------------|-------|
| R1.AC1 | manual check, 3 taps from home | P2 |
| R1.AC2 | automated test (search, incl. diacritics) | P2 |
| R1.AC3 | manual usability check, 3 first-time users | P9 |
| R1.AC4 | rich text: test in P2; images and attachments: test + manual in P6 | P2, P6 |
| R1.AC5 | manual check in both languages | P2 |
| R1.AC6 | test + manual with a 100,000-character note | P2 |
| R2.AC1 | automated 2-device test, measure under 5 s (exit gate) | P3a |
| R2.AC2 | scripted test with 5 simulated clients (exit gate) | P3a |
| R2.AC3 | automated test (delete syncs) | P3a |
| R3.AC1 | automated test with network off | P2 |
| R3.AC2 | automated 2-device test | P3a |
| R3.AC3 | automated two-device offline merge test | P1, P3a |
| R3.AC4 | automated app-restart test | P2 |
| R3.AC5 | test: outdated app still opens local notes | P3a |
| R4.AC1 | automated test, measure under 2 s (exit gate) | P5 |
| R4.AC2 | automated concurrent-edit test | P1, P5 |
| R4.AC3 | manual check | P5 |
| R5.AC1 | automated tests: no open sign-up endpoint, unauthenticated reads rejected (P3a); invite flow, single use, expiry (P3b) | P3a, P3b |
| R5.AC2 | automated permission test | P4 |
| R5.AC3 | automated test: revoked user's reads, pushes and live updates rejected; local copy removed at next sync (P4); revoke-mid-edit closes the connection (P5) | P4, P5 |
| R5.AC4 | test: removal revokes shares that came through that team only | P4 |
| R5.AC5 | test: leaving a note affects only the leaver | P4 |
| R5.AC8 | test: removal ends shares in both directions through that team, preview shown, re-share through another common team works | P4 |
| R5.AC9 | test: promote, demote, last owner cannot leave (P3b); team deletion ends memberships and shares, notes stay with owners (P4) | P3b, P4 |
| R5.AC6 | test: create a team, join a second team, no open sign-up | P3b |
| R5.AC7 | test: account limit and 3-teams-per-user limit refused with a message; the invite stays valid; an existing user can still join another team; concurrent accepts cannot exceed the limit; existing accounts keep working when the limit is lowered | P3b |
| R6.AC1 | manual check | P7 |
| R6.AC2 | manual check (create, find, read aloud) | P7 |
| R6.AC3 | manual check | P7 |
| R6.AC4 | manual check offline | P7 |
| R6.AC5 | manual check in both languages | P7 |
| R6.AC6 | manual check | P8 |
| R6.AC7 | test (cap; no sending without a user request) + manual | P8 |
| R6.AC8 | automated permission test on AI path, incl. injection attempt | P8 |
| R7.AC1 | automated test: restore within 30 days (incl. Yjs doc), not after | P3a |
| R7.AC2 | check: TLS test, hosting setting for encryption at rest recorded as evidence (P3a); secret scan in CI from P1; restore drill evidence (P3b) | P1, P3a, P3b |
| R7.AC3 | automated kill-during-sync test | P2, P3a |
| R7.AC4 | test: delete now purges note, history and attachments | P3a (attachments in P6) |
| R7.AC5 | test: edit to a deleted note gives a recovered copy and an in-app notice for the owner | P3a |
| R7.AC6 | test: upload only after consent, sign-out wipe | P2 (guest space), P3a (upload) |

Project-level done: every phase is `done` in ROADMAP.md, with its own verification evidence.

## Environment and access
- Needs: GitHub repo and CI, Fly.io (or equivalent) account, Expo EAS account, Apple Developer and Google Play accounts for internal distribution, an LLM API key (name only: LLM_API_KEY), DATABASE_URL, AUTH_SECRET. No separate speech API key: dictation uses the platform recognizer.
- Must not touch: production data in tests; `.env*` files; applied migrations; the shared CRDT schema without the design process.
- Note: the folder is not yet a git repository; the first run can set that up as a task.

## Open items
- Decided in design or phase runs: auth library, attachment storage product, delete-vs-edit details, Yjs compaction threshold, "share with whole team" button (deferred).
- **Needs a user decision in design (before P4):** team removal and ownership edge cases: what happens to shares the removed user made as an owner; what happens when a team owner leaves or is removed; ownership transfer; team deletion.
- Optional, not required by any requirement: Maestro end-to-end tests, 80% coverage, cost dashboard, sync health check, separate staging environment. Included only if cheap, and not part of phase text.
- Push notifications are a later optional phase, not in this plan.
- PROJECT.md is stale (one team, Better Auth, out-of-scope line, push): refresh with `/vb:init`.
