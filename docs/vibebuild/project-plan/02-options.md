# Options: note (whole project)
Source: 01-requirements.md v6, PROJECT.md. Version 3 (re-checked against requirements v6; G1 resolved). Version 2 added Decision 2. Greenfield, so no code to reuse and no codebase research was needed.

## Analysis update for requirements v5 (2026-11-03)
Option B (Decision 1) still holds: stories US1-US20 and rules BR1-BR14 do not change the sync model.

| # | Finding | Evidence | Handling |
|---|---------|----------|----------|
| G1 | Invites per team plus "anyone can create a team" is a chain of open sign-up: an invited user can create a team and invite strangers, so the invite-only and about-10-user limits stop meaning anything. | BR1, BR14, R5.AC1, R5.AC6, Constraints (scale) | **Resolved** in clarify: BR15 (operator-set account limit, default 10) and BR14/R5.AC7 (3 teams per user), requirements v6. |
| G2 | R5.AC4 revokes access "through that team", but nothing records which shares came through which team. | R5.AC4, BR14 | Solved by Decision 2 (each share records its team). |
| G3 | R5.AC2 is explicit per-note sharing, while "team note" in the Goal could mean a team-owned note. | R5.AC2, Goal | Decision 2. |
| G4 | PROJECT.md and ROADMAP.md still say invite-only and assume one team. | ROADMAP P3, P4; PROJECT.md | Plan and design update ROADMAP; refresh the profile with `/vb:init`. |

Hardest and least certain [opinion]: unchanged (rich-text editor on Yjs in React Native; permission correctness across REST, live sync, files and AI). Several teams add one more permission dimension, which makes the single permission module more important. Prove first: the P1 editor and offline-merge spike. Not building yet [opinion]: team-switching polish, team-wide search, roles beyond owner and member.

## Analysis (opinions marked [opinion])

**Clear and strong**
- The goals are concrete and testable (R2 to R4 each have measurable criteria). Scale is small (about 10 users), so simple hosting is acceptable. No E2E encryption keeps server search and AI simple.

**Gaps and contradictions**
- R5.AC3 (revoked user can no longer read) vs R3 (offline copies): a revoked user's device still holds a local copy until it reconnects. Access can only be guaranteed to end after their next sync; data already on a device cannot be erased remotely. Needs a stated rule.
- R7.AC1 (restore deleted notes) vs R2.AC3 (delete syncs everywhere): needs soft-delete with a retention period, not a hard delete.
- R6.AC6/AC8 (AI answers over only readable notes): the AI path must enforce the same permissions as R5, on the server.
- R1.AC4 (images and attachments) offline: attachments are large; "sync within 5 s" (R2.AC1) can only apply to text, not big files. Needs a size limit and a separate rule.
- The out-of-scope list is still empty (deferred), so scope control is weak.

**Hardest and most uncertain** [opinion]
1. A rich-text editor that co-edits and works offline inside React Native. Most mature rich-text editors with CRDT bindings run in a web view, which affects feel, keyboard behavior and voice dictation insertion. This is the biggest technical risk to "easy to use".
2. CRDT merge correctness across offline devices (R3.AC3, R4.AC2) and data growth over time.
3. Sharing, revocation and AI permission checks all depending on the same server-side rules.

**Prove first**
- A spike: Expo app + rich-text editor bound to Yjs, two devices edit offline, reconnect, no lost edits.
- That voice dictation can insert text into that editor.

**Not to build yet** [opinion]
- AI answers (R6.AC6-AC8), voice commands beyond dictation, attachment sync beyond small images, web app. All depend on a working notes core.

## Options (overall architecture and sync model)

### Option A: CRDT everything
Every note, its metadata (title, folder, tags) and the note list live in Yjs documents. Devices keep Yjs state in local SQLite and sync through one WebSocket server that stores updates in Postgres.
- Satisfies: R2, R3, R4 fully and uniformly. Partly: R5 (permissions and revocation sit awkwardly in a CRDT; the server must still filter access), R7.AC1 (needs soft-delete flags in the CRDT).
- Pros: one sync mechanism; offline merge for all data.
- Cons: access control inside CRDTs is hard; CRDT state grows; queries and search over metadata are harder; harder to debug.
- Main risk: sharing and revocation mistakes leaking data.
- Effort: L.

### Option B: Hybrid (recommended)
The note body is a Yjs document per note (rich text co-editing and offline merge). Everything else (note list, folders, tags, sharing, accounts, soft-delete) is ordinary server-authoritative relational data in Postgres, synced with a simple versioned pull/push and a local outbox when offline. The server checks permissions on every request and on every WebSocket connection.
- Satisfies: all of R1 to R7. R3.AC3 by CRDT for text, last-write-wins for metadata (acceptable).
- Pros: CRDT only where it is needed; permissions and search are plain SQL and easy to reason about; AI reads notes server-side with the same permission check (R6.AC8); soft-delete and restore are simple.
- Cons: two sync paths to build and test; metadata conflicts resolve by last-write-wins, which can surprise users in rare cases.
- Main risk: the two paths drifting out of sync (a note exists in one but not the other).
- Effort: M to L.

### Option C: Managed local-first sync service
Use a hosted or ready-made sync layer (for example a managed Postgres-to-SQLite sync product, with Yjs for rich text) instead of writing our own sync server.
- Satisfies: R2, R3 well; R4 depends on the product; R5 depends on its permission model.
- Pros: less sync code to write; faster to a first working sync.
- Cons: vendor cost and lock-in, which conflicts with the low-cost goal and the preference for libraries over hosted services (as with auth); limited control over permissions and the AI path; product features and pricing must be checked before relying on it [opinion: not verified here].
- Main risk: a product limit discovered late; cost growth.
- Effort: M.

## Recommendation
**Option B (Hybrid).** It uses CRDTs only for rich-text co-editing, where they are clearly best (R3.AC3, R4), and keeps sharing, revocation, deletion and AI permission checks in plain server logic, which is where the riskiest requirements are (R5, R6.AC8, R7). Weakness, stated honestly: it is more code than Option C and has two sync paths, so it needs strong tests and an early spike on the editor. Option A is attractive for uniformity but moves our hardest security problem (access control) into the hardest data structure.

## Decision 2 options: how notes relate to teams (new)
| | **T-A: Per-note sharing** | **T-B: Team-owned notes** | **T-C: Both** |
|---|---|---|---|
| Idea | A note belongs to its owner. Sharing adds specific people from teams you both belong to. Each share records the team it came through. A "share with whole team" button copies the current members. | A note lives in one team or in your personal space. All team members see team notes. | Team spaces plus per-note sharing for personal notes. |
| Requirements | R5.AC2, AC3, AC4 (via the recorded team), AC5, BR2, BR3 fit as written. | R5.AC2 changes ("specific members" becomes "whole team"); BR3 and D2 need rewording. | Satisfies all, with rule rewording. |
| Pros | One permission mechanism (the member list already in the design). Simple to test. Matches approved D1 and D2. Smallest leak surface. | Matches "team note" naturally. Almost no per-note sharing UI. | Most flexible. |
| Cons | Sharing is person by person; new team members do not get old shared notes automatically. | No private sharing inside a team; moving a note between teams needs rules. | Two permission paths, harder to reason about and test. |
| Main risk | Sharing feels tedious. | Over-sharing: everyone in a team sees everything. | Complexity and leaks in the riskiest area. |
| Effort | S to M | M | M to L |
| Roadmap impact | P4 keeps its scope. | P3 and P4 gain team spaces. | P3 and P4 grow. |

Recommendation: T-A. It is the only option that fits R5.AC2 as written and the approved D1 and D2 without rewording requirements, and it keeps one permission mechanism. Weakness: if the team finds person-by-person sharing tedious, T-B or T-C can be a later phase, and T-A's per-note member list can grow into them.

## Decision 2
- Chosen: **T-A (per-note sharing)**, by the user.
- Reason: fits R5.AC2, D1 and D2 as written; one permission mechanism; each share records the team it came through, which makes R5.AC4 testable.
- Rejected: T-B (needs R5.AC2 and BR3 reworded; over-sharing risk); T-C (two permission paths, most complex).
- Carry into plan and design: `note_members` rows carry `via_team_id`; sharing is allowed only with someone who shares a team with the owner; team removal revokes shares with that `via_team_id`; "share with whole team" copies current members and is deferred as later sugar.
- Carry into plan and design: the account limit (BR15) and the 3-teams-per-user limit (R5.AC7) are plain server rules enforced where invitations are accepted and teams are created (P3); they do not involve the permission module.
- Nothing is pending from this stage.

## Decision 1
- Chosen: **Option B (Hybrid)**, by the user.
- Reason: CRDT only for note text; sharing, revocation, deletion and AI permission checks stay in plain server logic.
- Rejected: Option A (access control inside CRDTs is hard and risky); Option C (vendor cost and lock-in, unverified limits).
- Carry into plan: spike the editor + Yjs offline merge first; define the revocation-vs-offline rule, soft-delete retention and attachment size limit.
