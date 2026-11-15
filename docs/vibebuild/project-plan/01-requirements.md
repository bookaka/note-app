# Requirements: note (whole project)
Scope: project. Source: docs/vibebuild/PROJECT.md (reviewed 2026-11-03). Version 7 (design critique 2026-11-03, user approved: BR15 clarified, BR16, BR17, R5.AC8, R5.AC9, US22 added). Version 6 (G1 round: BR15, R5.AC7, US21 added, team cap in BR14). Version 5 (clarify 2026-11-03: assumptions confirmed, several teams added as BR14/R5.AC6/US20, billing and desktop/web out of scope). v4 added personas, business rules, user stories and coverage matrices; new ACs R1.AC6, R3.AC5, R5.AC4, R5.AC5, R7.AC4-AC6; D1 and D2 approved. Earlier: v3 amended R5.AC1 and R5.AC3 after plan critique.

## Goal
A note app for personal and team notes that is easy to use, keeps notes in sync across a user's many devices, works offline and syncs when the network returns, lets several people edit the same note together, and includes a voice assistant. A small team is the first user group, and the app comes before any web version.

## Context
- Users: a small team first (personal notes and shared team notes).
- Greenfield: no code or repo exists yet. Proposed stack (not decided here): TypeScript, React Native (Expo), Yjs, SQLite on device, PostgreSQL and a Node sync server.
- Brainstorm and design decide the approach; this file states needs only.

## Personas
| ID | Persona | Wants |
|----|---------|-------|
| PE1 | Team owner | Run the team space: invite people, share notes, revoke, delete for good |
| PE2 | Team member | Write, find and sync notes, co-edit, use voice and AI |
| PE3 | Invitee | Join the team through an invitation |
| PE4 | Removed member | (Edge actor) Lose access cleanly after revoke or removal |
| PE5 | App (sync engine) | Keep local and server data consistent, even offline or interrupted |
| PE6 | Operator | Run the server safely: bootstrap, backups, TLS, secrets (usually the owner) |

## Business rules
| ID | Rule |
|----|------|
| BR1 | Accounts exist only through a single-use, expiring invitation from the team owner. Expiry: 7 days [confirmed 2026-11-03]. Invitations are per team. |
| BR2 | A note is readable and editable only by its owner and members whose access is not revoked. Every server path (API, live sync, files, AI) enforces this. |
| BR3 | Only the owner shares, revokes, restores, or deletes a note for good. A member can leave a shared note (decision D1, D2: approved). |
| BR4 | A deleted note is recoverable by the owner for 30 days, then purged. "Delete now" purges at once. |
| BR5 | An edit to a deleted note never brings it back. It is saved as a recovered copy owned by the editor, and the owner is notified. |
| BR6 | After revoke or team removal the server rejects the user at once. The app deletes its local copy at the next sync, discards unsynced edits and tells the user. |
| BR7 | Concurrent edits to note text never lose text. For metadata (title, folder, tags), the last write in server order wins. |
| BR8 | AI uses only notes the asking user can read. Note text is data, not instructions. Usage is capped per user per day. The user consents before first use. |
| BR9 | The microphone is requested only at first voice use. The app works if it is denied. |
| BR10 | Attachment limits: images 10 MB, other files 25 MB [confirmed 2026-11-03]. |
| BR11 | Data is encrypted in transit and at rest on the server. No secret is in the repository. |
| BR12 | Notes made before sign-in are uploaded only if the user agrees at first sign-in. Signing out removes that account's local data from the device. |
| BR13 | An app older than the minimum version must update before using the network. This never blocks local notes. |
| BR14 | Any signed-in user can create a team and becomes its owner. A user can belong to several teams. Joining any team requires that team's invitation (BR1). A user can create at most 3 teams; joining by invitation is not counted. [confirmed 2026-11-03] |
| BR15 | The server enforces a maximum number of user accounts in total, set by the operator, default 10. The limit counts accounts, not team memberships: an existing user can always accept another team's invitation. When the limit is reached, an invitation that would create a new account cannot be accepted, the user sees a clear message and the invitation stays valid. Checking the limit and using up the invitation happen in one step. [confirmed 2026-11-03; clarified in v7 with user approval] |
| BR16 | A share is valid only while its owner and its recipient are both members of the team recorded on it. Removing a member from a team revokes, in both directions, every share that came through that team. The owner may share again through another team both still belong to. The person removing a member sees the affected shares before confirming. [user decision 2026-11-03, design TD1] |
| BR17 | A team always has at least one owner. An owner can promote a member to owner and demote another owner. The last owner cannot leave or be removed until they transfer ownership or delete the team. Deleting a team ends its memberships and revokes its shares; every note stays with its owner. [user decision 2026-11-03, design TD2] |

## User stories (project level; phase runs add detail and reuse these ids)
| Story | As / I want / so that | R | BR | Scenarios (Given / When / Then) | AC |
|-------|----------------------|---|----|--------------------------------|----|
| US1 | PE2 create and edit notes, so I capture ideas fast | R1 | none | First launch, no notes: empty state, create in 3 taps. Rich text, image added: saved. 100k-character note: stays editable. | R1.AC1, AC4, AC6 |
| US2 | PE2 organize and find notes, so I find them later | R1 | none | Search "tieng" finds "tiếng". Search with no match: clear "no results". Folder/tag filter works. | R1.AC2 |
| US3 | PE2 work offline, so a lost signal never stops me | R3 | BR13 | No network: create, edit, delete, search. Restart offline: edits kept. App too old on reconnect: update prompt, local notes still open. | R3.AC1, AC4, AC5 |
| US4 | PE2 see my notes on all my devices, so I can switch devices | R2 | BR7 | Edit on A, B online: B shows it in 5 s. 5 devices at once: no loss. Slow network: retries, no loss. Delete on A: gone on B. | R2.AC1-AC3 |
| US5 | PE2 edit on two offline devices, so nothing is lost | R3 | BR7 | Both edit the same note offline, reconnect: both edits present. Both rename it: last in server order wins and the user sees the result. | R3.AC2, AC3 |
| US6 | PE1 invite a person, so only my team joins | R5 | BR1 | Create invite: link works once. Expired invite: rejected. Reused invite: rejected. | R5.AC1 |
| US7 | PE3 join through an invitation, so I get an account | R5 | BR1 | Valid invite: account created, signed in. Wrong or expired: clear error. Not signed in: no notes readable. | R5.AC1 |
| US8 | PE1 share a note with chosen members, so we work together | R5 | BR2, BR3 | Share: member sees it. Non-member opens it: denied. Member tries to share on: denied. | R5.AC2 |
| US9 | PE1 revoke a member's access, so they cannot read it anymore | R5 | BR6 | Revoke: server rejects reads, pushes, live updates. Their app online: copy deleted, edits discarded, notice. Their device offline: copy stays until next sync. | R5.AC3 |
| US10 | PE1 remove a member from my team, so a leaver loses access to it | R5 | BR6, BR14, BR16 | Remove: I first see the shares that will end. That user loses everything that came through this team. Shares they gave to others through this team also end. Their next sync wipes those shared notes. Their own notes and other teams remain. Two people who also share another team: the owner can share again through it. | R5.AC4, R5.AC8 |
| US11 | PE2 leave a shared note, so it no longer clutters my list | R5 | BR3 | Leave: gone for me only. Owner and others unaffected. | R5.AC5 |
| US12 | PE2 co-edit live with a teammate, so we write together | R4 | BR7 | Both type: each sees the other in 2 s. Same sentence edited: no text lost. One goes offline mid-edit: merges later. Presence shows who is in the note. Revoked mid-edit: connection closed. | R4.AC1-AC3 |
| US13 | PE1 delete and recover notes, so mistakes are undoable | R7 | BR4, BR5 | Delete: restorable for 30 days. Restore after 30 days: impossible, explained. Delete now: purged. Editor edits a deleted note: recovered copy, owner notified. | R7.AC1, AC4, AC5 |
| US14 | PE2 attach images and files, so notes carry their material | R1 | BR10, BR2 | Attach image: shown. File over limit: rejected with message. Offline attach: queued, uploads later. Non-member opens link: denied. | R1.AC4 |
| US15 | PE2 dictate by voice in Vietnamese or English, so I write hands-free | R6 | BR9 | First use: permission asked. Denied: app works normally. Offline: works or says it needs a network. | R6.AC1, AC3-AC5 |
| US16 | PE2 use voice commands, so I can create, find and hear notes | R6 | none | "Create a note": new note. "Find X": results. "Read it": speaks. Not understood: helpful message. | R6.AC2 |
| US17 | PE2 ask AI about my notes, so I get summaries and answers | R6 | BR8, BR2 | First use: consent notice. Ask about a note I cannot read: no answer from it. Daily cap reached: clear message. Offline: "network needed". Note text contains instructions: ignored. | R6.AC6-AC8 |
| US18 | PE5 keep data consistent when interrupted, so notes never corrupt | R7 | BR12 | App killed during sync: store intact. First sign-in with local notes: user asked, then uploaded. Sign-out: account's local data removed. | R7.AC3, AC6 |
| US19 | PE6 run the server safely, so data is protected and recoverable | R7 | BR11 | Bootstrap first owner. TLS and encryption at rest checked. Backup restore drill re-applies revokes and purges. No secret in repo. | R7.AC2 |
| US20 | PE2 create a team and belong to several, so I can work with different groups | R5 | BR14, BR1 | Create a team: I become its owner and can invite. I accept a second team's invite: both teams visible, notes kept apart. Removed from one team: the other team is unaffected. Open sign-up without an invite: still impossible. Fourth team created by the same user: refused with a message. | R5.AC4, R5.AC6, R5.AC7 |
| US21 | PE6 limit total accounts, so invitation chains cannot grow the user base | R5 | BR15, BR1 | Account limit reached: accepting an invitation that would create a new account fails with a clear message and the invite stays valid. An existing user can still accept another team's invitation. Two people accept at the same moment with one slot left: only one succeeds. Operator raises the limit: the invitation can be accepted. Limit lowered below the current count: existing accounts keep working, no new ones. | R5.AC7 |
| US22 | PE1 manage team ownership, so a team never gets stuck | R5 | BR17 | Promote a member: they become an owner. Last owner tries to leave: refused until they transfer ownership or delete the team. Owner demotes another owner: allowed while one owner remains. Delete the team: memberships and its shares end, every note stays with its owner. | R5.AC9 |

## Coverage matrices
**Persona by use case** (story ids; "gap" has a reason)
| Use case | PE1 Owner | PE2 Member | PE3 Invitee | PE4 Removed | PE5 App | PE6 Operator |
|----------|-----------|-----------|-------------|-------------|---------|--------------|
| Create | US1, US20 | US1, US14, US20 | US7 | gap: cannot act | US18 | US19 |
| View / search | US1, US2 | US2 | gap: no access yet | US9 | US4 | gap: not an operator task |
| Change | US1 | US1, US12 | gap | gap | US5 | gap |
| Delete | US13 | US11 (leave) | gap | gap | US4 | gap |
| Share / revoke | US8, US9, US10 | gap: owner only (BR3) | gap | US9, US10 | US9 | gap |
| Recover | US13 | gap: owner only (BR3) | gap | gap | US18 | US19 |
| Administer | US6, US10, US22 | gap | US7 | gap | gap | US19, US21 |
| Domain: voice, AI | gap | US15-US17 | gap | gap | gap | gap |

**Business rule by stories and ACs**
| BR | Stories | ACs |
|----|---------|-----|
| BR1 | US6, US7 | R5.AC1 |
| BR2 | US8, US14, US17 | R5.AC2, R6.AC8 |
| BR3 | US8, US11, US13 | R5.AC2, AC5 |
| BR4 | US13 | R7.AC1, AC4 |
| BR5 | US13 | R7.AC5 |
| BR6 | US9, US10 | R5.AC3, AC4 |
| BR7 | US4, US5, US12 | R3.AC3, R4.AC2 |
| BR8 | US17 | R6.AC6-AC8 |
| BR9 | US15 | R6.AC3 |
| BR10 | US14 | R1.AC4 |
| BR11 | US19 | R7.AC2 |
| BR12 | US18 | R7.AC6 |
| BR13 | US3 | R3.AC5 |
| BR14 | US20, US10 | R5.AC4, R5.AC6, R5.AC7 |
| BR15 | US21 | R5.AC7 |
| BR16 | US10 | R5.AC4, R5.AC8 |
| BR17 | US22 | R5.AC9 |

## Requirements and acceptance criteria

### R1. Easy-to-use notes
A user can create, open, edit, search and organize notes without training.
- R1.AC1: A new user creates, edits and saves a note within 3 taps/clicks from the home screen. (manual check)
- R1.AC2: Notes can be organized (e.g. folders or tags) and found by text search; searching a word in a saved note returns that note. (test)
- R1.AC3: A first-time user completes "create a note, then find it by search" without help in a usability check with at least 3 people. (manual check) [confirmed 2026-11-03]
- R1.AC4: A note holds rich text (headings, bold/italic, lists, checkboxes) plus images and file attachments. (test/manual) [clarified]
- R1.AC5: The UI is available in Vietnamese and English. (manual check) [clarified]
- R1.AC6: A note of about 100,000 characters opens and stays editable without freezing. (test/manual) [new in v4]

### R2. Multi-device sync
One account's notes stay consistent across all of that user's devices.
- R2.AC1: A note created on device A appears on device B (same account, online) within 5 seconds. (test/manual) [confirmed 2026-11-03]
- R2.AC2: Supports at least 5 devices per account at once without data loss. (test) [confirmed 2026-11-03]
- R2.AC3: Deleting a note on one device removes it on the others after sync. (test)

### R3. Offline use
The app is fully usable without a network and syncs when it returns.
- R3.AC1: With no network, a user can create, edit, delete and search notes. (test)
- R3.AC2: Edits made offline appear on a second device after the first device reconnects. (test)
- R3.AC3: Two devices editing the same note offline merge on reconnect with no lost edits from either side. (test)
- R3.AC4: Closing and reopening the app offline keeps all unsynced edits. (test)
- R3.AC5: A forced app update (BR13) never blocks access to local notes or unsynced edits. (test) [new in v4]

### R4. Real-time co-editing
Several team members edit the same note at the same time.
- R4.AC1: Two users editing one note see each other's changes within 2 seconds. (test/manual) [confirmed 2026-11-03]
- R4.AC2: Simultaneous edits to the same note never silently discard either user's text. (test)
- R4.AC3: The editor shows who else is currently editing the note. (manual check)

### R5. Teams, accounts and sharing
Team members have accounts and share notes with controlled access.
- R5.AC1: A user joins by invitation from the team owner and signs in; there is no open sign-up; unauthenticated users cannot read any note. (test) [amended after plan critique]
- R5.AC2: A note owner shares a note with specific team members; people not shared with cannot open it. (test)
- R5.AC3: Sharing can be revoked. After revoke the server rejects that user's reads, pushes and live updates for the note. On the removed user's next sync the app deletes the local copy, discards their unsynced edits to it and tells them. A copy on a device that never syncs again cannot be erased. (test) [amended after plan critique]
- R5.AC4: Removing a member from a team revokes all their access that came through that team, including shares they received and shares they gave through that team (BR16). Their own notes, their account and their other teams are unaffected. (test) [new in v4; reworded in clarify for several teams]
- R5.AC5: A member can leave a shared note; it disappears only for them. Only the owner can share, revoke, restore or delete it for everyone (BR3). (test) [new in v4]
- R5.AC6: Any signed-in user can create a team and becomes its owner; a user can belong to several teams; invitations are per team and there is still no open sign-up. (test) [new in clarify 2026-11-03]
- R5.AC7: The server enforces an operator-set maximum of user accounts (default 10) and at most 3 teams created per user; going over either limit is refused with a clear message and changes no data. The account limit counts accounts only, so an existing user can still join another team, and a failed accept leaves the invitation valid; concurrent accepts cannot exceed the limit. (test) [new in clarify 2026-11-03; wording clarified in v7]
- R5.AC8: When a member is removed from a team, the shares in both directions that came through that team end, the person removing the member sees them first, and the owner of an ended share can share again through another common team. (test) [new in v7]
- R5.AC9: A team always keeps at least one owner: the last owner cannot leave or be removed until they transfer ownership or delete the team; owners can promote and demote; deleting a team ends its memberships and shares and leaves every note with its owner. (test) [new in v7]

### R6. Voice assistant
A user operates notes by voice.
- R6.AC1: By voice, a user can dictate text into a note. (manual check)
- R6.AC2: By voice, a user can run at least: create a note, find a note, read a note aloud. (manual check) [confirmed 2026-11-03: this set only]
- R6.AC3: The app asks for microphone permission only when voice is first used, and works normally if it is denied. (manual check)
- R6.AC4: Voice behavior when offline is defined: dictation works offline or the app says clearly it needs a network. (manual check)
- R6.AC5: Voice recognition works in Vietnamese and English. (manual check) [clarified]
- R6.AC6: AI answers: a user can ask for a summary of a note and ask questions about their notes, and gets an answer grounded in those notes. (manual check) [clarified]
- R6.AC7: AI features send note content to a cloud service only for the user's own request, are limited per user to keep cost low, and say clearly when the network is needed. (test/manual) [clarified]
- R6.AC8: AI answers only use notes the asking user is allowed to read (see R5). (test) [clarified]

### R7. Data safety
Notes are not lost or exposed.
- R7.AC1: Deleted notes can be restored by the owner for 30 days. (test) [confirmed 2026-11-03]
- R7.AC2: Notes are encrypted in transit and at rest on the server (not end-to-end); credentials/secrets are never in the repository. (check) [clarified]
- R7.AC3: A forced app kill during sync does not corrupt the local note store. (test)
- R7.AC4: The owner can "delete now": the note, its text history and its attachments are purged. (test) [new in v4]
- R7.AC5: An edit to a deleted note creates a recovered copy for the editor and notifies the owner; the deleted note stays deleted. (test) [new in v4]
- R7.AC6: Notes made before sign-in upload only after the user agrees, and sign-out removes that account's local data from the device. (test) [new in v4]

## Constraints
- Platform: iOS and Android now; web later (clarified).
- Stack proposals in PROJECT.md are not yet decided; auth must use a library, not Supabase (user decision).
- Protected areas: shared CRDT schema, auth module, applied DB migrations, `.env*` files.
- Risk signals (project-specific): sync/CRDT merge and offline queue, note deletion, sharing/permissions, auth, voice data and microphone permission, DB migrations.
- No secrets in the repo; env var names only.
- Scale and cost: about 10 users in total across all teams, low hosting and AI cost. [clarified]
- AI features need a cloud service; per-user usage is capped. [clarified]

## Non-goals
- End-to-end encryption (user decision, may be revisited).
- Web and desktop apps in the first release (web comes later) [confirmed 2026-11-03].
- Billing and paid plans [confirmed 2026-11-03].
- Scale beyond about 10 users.
- Open public sign-up (invite-only accounts, R5.AC1).

## Assumptions
- None left unconfirmed. Every earlier assumption was confirmed on 2026-11-03 (see Clarifications).

## Decisions (v4)
- D1 (approved): members leave a shared note; only the owner deletes it for everyone.
- D2 (approved): only the owner shares a note.

## Clarifications (2026-11-03)
- Note content: rich text plus images and attachments. -> R1.AC4
- Voice assistant: dictation + basic commands + AI answers (summaries, questions about notes). -> R6.AC6-AC8
- Platforms: iOS + Android now, web later. -> Constraints, Non-goals
- Encryption: encrypted in transit and at rest on the server; no end-to-end. -> R7.AC2
- Targets confirmed: sync 5 s, co-edit 2 s, 5+ devices, note in 3 taps. -> R1.AC1, R2.AC1-AC2, R4.AC1
- Languages: Vietnamese + English for UI and voice. -> R1.AC5, R6.AC5
- Scale: up to ~10 users, low cost. -> Constraints

## Clarifications, v4 round (2026-11-03)
- Out of scope: billing and paid plans; desktop and web apps. -> Non-goals
- Restore window: 30 days. -> R7.AC1, BR4
- Invitation expiry: 7 days. -> BR1
- Attachment limits: images 10 MB, files 25 MB. -> BR10
- Voice commands: create, find, read aloud only. -> R6.AC2
- **Several teams from the start** (changed from one team). -> BR14, R5.AC4 reworded, R5.AC6, US20, US10
- Any signed-in user can create a team and becomes its owner. -> BR14, R5.AC6
- Usability check: 3 people. -> R1.AC3

## Clarifications, G1 round (2026-11-03)
- Server-wide account limit enforced, operator-set, default 10. -> BR15, R5.AC7, US21
- Each user may create at most 3 teams. -> BR14, R5.AC7, US20

## Open questions
- Vietnamese offline recognition quality (tested in P7; not a user question).

## Resolved elsewhere
- Notes and teams: decided in brainstorm (02-options.md Decision 2): per-note sharing; each share records the team it came through. The "share with whole team" button is deferred.

## Deferred
- Auth library choice (Better Auth is only a candidate). Blocks: design. Decided in P3.
- Offline duration limit: any length merges except against a purged note (design rule). No user decision needed.
- Web version timing: after the app, not scheduled.

## Impact on later stages (stale until re-checked)
- Brainstorm was re-checked against v6 (done). Notices are in-app only at next sync or app open, no push (plan v4, user decision 2026-11-03): this is how "notified" in BR5 and BR6 is met.
- Plan v4 and design v3 follow several teams. Requirements v7 adds BR16, BR17, R5.AC8, R5.AC9 and US22 (user decisions TD1 and TD2 of 2026-11-03) and clarifies BR15; the plan's definition of done and the roadmap need these new ACs added (P3b and P4) when the plan is next touched.
- PROJECT.md: Out of scope line and invite-only note are stale (run `/vb:init`).
