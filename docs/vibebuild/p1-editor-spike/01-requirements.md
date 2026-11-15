# Requirements: P1 Foundation and editor spike
Scope: feature, phase P1 of docs/vibebuild/ROADMAP.md. Source: project-plan/01-requirements.md v7, 03-plan.md v5 (P1 row), 04-design.md v4. Version 1. Track: standard. Gates: off.

## Goal
Prove, with the least code, that a rich-text editor bound to a Yjs document works in the React Native (Expo) app: two devices edit the same note offline, reconnect, and lose no text; Vietnamese typing, dictated text and an embedded image work in it. At the same time create the monorepo and CI that every later phase uses. The deliverable is a demo plus a written go/no-go on the editor, so that P2 does not build on an unproven base.

## Context
- Greenfield: the folder `D:\project\note` has docs only; no code, no git repository.
- The architecture (04-design.md) says the note body is a Yjs document, the editor is likely a web-view editor, and the spike schema and dev server are provisional and are removed or locked down at the start of P3a.
- The phase serves, as proof or feasibility only: R3.AC3, R4.AC2, R6.AC1, R1.AC4, and the CI part of R7.AC2 (secret scan). It builds no product features.

## Personas
| ID | Persona | Wants |
|----|---------|-------|
| PE2 | Team member (as the end user of the editor) | Type, format and dictate in a note without surprises or lost text |
| PE5 | App (sync engine, spike level) | Exchange Yjs updates and converge after being offline |
| PE7 | Maintainer | A clear go/no-go on the editor and a base (repo, CI) to build on |
| PE8 | CI | Fail the build on lint, type, test or secret problems |

## Business rules
| ID | Rule |
|----|------|
| BR7 | Concurrent edits to note text never lose text (project rule, proven here for text). |
| BR11 | No secret is in the repository; CI scans for them (project rule, CI part). |
| PB1 | Spike data is disposable: no real notes are used, and the spike schema is provisional. |
| PB2 | The dev sync server is unauthenticated and runs only on the developer's machine or local network; it is removed or locked down at the start of P3a. |
| PB3 | A no-go on the rich-text editor stops the phase and asks the user before any fallback (plain text on Yjs) is used, because the fallback breaks R1.AC4 (project plan, P1 row). |
| PB4 | The phase is timeboxed (2 to 3 weeks); reaching the limit forces a go/no-go with the evidence so far. |

## User stories
| Story | As / I want / so that | Req | BR | Scenarios (Given / When / Then) | AC |
|-------|----------------------|-----|----|--------------------------------|----|
| US-P1-1 | PE7 a monorepo and CI, so later phases share one base | FR1 | BR11 | Fresh clone: install, lint, typecheck and tests run with the documented commands. CI fails when a lint error, type error, failing test or a planted fake secret is committed. A test run with no network still passes for non-network tests. | FR1.AC1-AC3 |
| US-P1-2 | PE2 write rich text with an image, so notes look right | FR2 | none | Format headings, bold, italic, lists, checkboxes: shown and kept after reload. Insert an image: shown and kept after reload. Open a 100,000-character note: stays editable. Type Vietnamese with a composing input method (Telex or VNI): text is not corrupted. | FR2.AC1-AC4 |
| US-P1-3 | PE5 edit the same note on two devices, online | FR3 | BR7 | Both type in the same paragraph at the same time: all text from both is present on both devices and they show the same result. One device is slow: it catches up. | FR3.AC1 |
| US-P1-4 | PE5 edit offline on two devices and reconnect, so nothing is lost | FR3 | BR7 | Both devices offline, each edits (same note, including the same paragraph): after reconnect both show identical text containing both edits. App is killed while offline and reopened: edits are still there and merge later. Dev server is down at reconnect: the app retries and merges when it is back. | FR3.AC2-AC4 |
| US-P1-5 | PE2 dictate text in Vietnamese or English, so I write hands-free | FR4 | none | Dictate into an empty note: text appears at the cursor. Dictate in the middle of existing text: inserted at the cursor, nothing overwritten. Dictate in Vietnamese with diacritics: kept. Microphone permission denied: the editor still works and says dictation is unavailable. | FR4.AC1-AC3 |
| US-P1-6 | PE7 a written go/no-go, so P2 starts on solid ground | FR5 | PB3, PB4 | All proof scenarios pass: report says go, with evidence and known limits. Any fails: report says no-go or conditional go, with evidence; the run stops and asks the user before any fallback. Timebox reached: report is written with what is known. | FR5.AC1-AC3 |

## Requirements and acceptance criteria
### FR1. Foundation (serves R7.AC2 CI part)
A pnpm monorepo and CI exist and are usable by every later phase.
- FR1.AC1: A fresh checkout has apps/mobile, apps/server and packages/shared; one documented command installs everything. (command)
- FR1.AC2: Documented commands run lint, typecheck and tests across the workspace and pass on the spike code. (command)
- FR1.AC3: CI runs lint, typecheck, tests and a secret scan on every change, and fails on a planted fake secret. (CI run / test)
- FR1.AC4: No real secret or `.env` file is committed; `.env.example` lists variable names only. (check)

### FR2. Rich-text editor on a Yjs document (serves R1.AC4 feasibility, R1.AC6 spot check)
A rich-text editor in the Expo app edits a Yjs document.
- FR2.AC1: Headings, bold, italic, bulleted and numbered lists and checkboxes can be created and are kept after the app reloads the note. (manual + test)
- FR2.AC2: An image can be embedded in a note and is kept after reload (image upload and sync are not in scope). (manual)
- FR2.AC3: A note of about 100,000 characters opens and stays editable without freezing. (manual + measurement noted in the report)
- FR2.AC4: Typing Vietnamese with a composing input method (Telex or VNI) on at least one device does not corrupt or duplicate text. (manual)

### FR3. Offline merge proof (serves R3.AC3, R4.AC2)
Two devices exchange Yjs updates through the dev sync server and converge.
- FR3.AC1: Two devices online edit the same paragraph at the same time; both end with identical text that contains both edits. (test + manual)
- FR3.AC2: Two devices offline each edit the same note, then reconnect; both end with identical text that contains both edits. (test + manual)
- FR3.AC3: An app killed while offline keeps its edits and merges them after restart and reconnect. (manual)
- FR3.AC4: If the dev server is unreachable at reconnect, the app keeps retrying and merges when it is back, with no edit lost. (test)

### FR4. Dictation into the editor (serves R6.AC1 feasibility)
Dictated text can be inserted into the editor.
- FR4.AC1: Dictated English text appears at the cursor, without overwriting existing text. (manual)
- FR4.AC2: Dictated Vietnamese text keeps its diacritics. (manual)
- FR4.AC3: If microphone permission is denied, the editor works normally and shows that dictation is unavailable. (manual)

### FR5. Go/no-go report
A written report decides whether P2 builds on this editor.
- FR5.AC1: A report states go, conditional go or no-go for the editor, with evidence for FR2, FR3 and FR4 (what was tested, on which devices, results, known limits). (document)
- FR5.AC2: The report records measured facts needed later: behavior of the OS recognizer (whether audio goes to a vendor, if observable), the editor's size impact, any keyboard or scrolling problems, and that iOS is untested and must be checked before the release phase. (document)
- FR5.AC3: On no-go or conditional go, the run stops and asks the user before any fallback is used (PB3). (process)

## Coverage
| BR | Stories | ACs |
|----|---------|-----|
| BR7 | US-P1-3, US-P1-4 | FR3.AC1-AC4 |
| BR11 | US-P1-1 | FR1.AC3, AC4 |
| PB1 | US-P1-1 | FR1.AC4 (no real data), FR5.AC1 |
| PB2 | US-P1-4, US-P1-6 | FR5.AC1 (limits stated) |
| PB3 | US-P1-6 | FR5.AC3 |
| PB4 | US-P1-6 | FR5.AC1 |

| Persona | Stories |
|---------|---------|
| PE2 | US-P1-2, US-P1-5 |
| PE5 | US-P1-3, US-P1-4 |
| PE7 | US-P1-1, US-P1-6 |
| PE8 | US-P1-1 |

Every FR has a story and every AC traces to a scenario. Gap: no story for deletion, sharing or recovery; these are outside P1.

## Constraints
- The phase must stay consistent with the approved architecture: Yjs document per note; spike schema and dev server provisional.
- Stack from PROJECT.md: TypeScript, React Native (Expo), pnpm, Node.js; editor library not chosen.
- Protected areas: the shared Yjs schema is only a provisional spike schema now; `.env*` files are never read or committed.
- Risk signals touched: CRDT merge and offline queue (approved as an exception: throwaway, no real data); voice and microphone permission (feasibility only).
- Timebox: 2 to 3 weeks (PB4).

## Non-goals
Accounts, real storage schema, search, folders and tags, i18n, real sync protocol, attachments upload, teams, sharing, AI, polish. Anything that needs real user data. Testing on iOS (no Mac or iPhone); the report states iOS as unproven.

## Assumptions
- [assumed] "Reload" means closing and reopening the note or the app.
- [assumed] The go/no-go report lives in `docs/vibebuild/p1-editor-spike/` and is the phase's evidence.

## Clarifications (2026-11-03)
- Devices: one real Android phone. -> FR2.AC4, FR4 run on it. [confirmed 2026-11-03]
- Second client for the merge test: an Android emulator on the PC (two real app instances). -> FR3.AC1-AC3 [confirmed 2026-11-03]
- iOS: not tested in P1 (no Mac or iPhone). The go/no-go report must say iOS is unproven and must be checked before P9. -> FR5.AC2, Non-goals [confirmed 2026-11-03]
- Vietnamese: the phone has a Vietnamese keyboard (Telex or VNI) and the tester can speak Vietnamese. -> FR2.AC4, FR4.AC2 are tested on the phone. [confirmed 2026-11-03]

## Open questions
- None.
