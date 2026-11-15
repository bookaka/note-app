# Plan: P1 Foundation and editor spike
Inputs: 01-requirements.md v1, 02-options.md (Decision: Option A first, B as second candidate), project-plan/03-plan.md v5 (P1 row). Version 1. Track: standard. Gates: off.

## Approach
Build the smallest base (monorepo, CI commands, Expo app, a throwaway dev sync server) and use it to test the three unknowns on the real Android phone as early as possible: Vietnamese composing input, a 100,000-character note, and dictation insertion. Try Option A (ProseMirror/TipTap in a web view, Yjs binding) first. If A fails those on day one or two, switch to Option B (Lexical) for the rest of the timebox. Then prove the offline merge with the phone and an Android emulator through the dev server, and write the go/no-go report.

## Scope
- In: pnpm monorepo (apps/mobile, apps/server, packages/shared), lint/typecheck/test commands, CI workflow file with secret scan, Expo app with the editor, throwaway Yjs sync server (local only), merge tests (automated and on devices), dictation insertion check, the go/no-go report.
- Out (Non-goals): accounts, real schema, search, i18n, real sync protocol, attachment upload, iOS testing, anything with real notes.

## Work breakdown (ordered milestones)
| # | Milestone and outcome | Depends on | Serves |
|---|-----------------------|-----------|--------|
| M1 | **Monorepo and commands.** Workspace installs with one command; lint, typecheck and test commands run on empty-but-valid packages; `.env.example`; `.gitignore`. | none | FR1.AC1, AC2, AC4 |
| M2 | **App shell and editor A on the phone.** Expo app runs on the real Android phone; editor A shows in a web view; the three unknowns are tested at once on the phone (Vietnamese Telex/VNI typing, 100,000-character note, formatting and an embedded image after reload). **Switch point:** if A fails any of these in a way that cannot be fixed within about 2 days, switch to B and repeat M2 with B. | M1 | FR2.AC1-AC4 |
| M3 | **Dev sync server and merge proof.** A throwaway Node server exchanges Yjs updates between clients; tests: two clients online same paragraph, two offline then reconnect, kill-and-reopen offline, server down at reconnect (automated test client for the logic, then the phone plus the emulator on real app instances). | M2 | FR3.AC1-AC4 |
| M4 | **Dictation into the editor.** English and Vietnamese dictated text inserted at the cursor on the phone; permission-denied behavior. | M2 | FR4.AC1-AC3 |
| M5 | **CI and secret scan.** CI workflow runs lint, typecheck, tests and a secret scan; a planted fake secret makes the scan fail (shown by running the same command locally, and in CI if a remote exists). | M1 | FR1.AC3 |
| M6 | **Go/no-go report.** Evidence for FR2 to FR4, measured facts (OS recognizer behavior if observable, editor size impact, keyboard and scroll problems), iOS stated as unproven, limits, and the decision. On no-go or conditional go: stop and ask the user. | M2-M5 | FR5.AC1-AC3 |

Timebox: 2 to 3 weeks; M2 is done in the first days so a switch to B is cheap. Reaching the limit forces M6 with the evidence so far (PB4).

## Risks
| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Vietnamese composing input breaks text in the web view | Medium | High | Tested first on the phone (M2); switch to B; if both fail: no-go and ask the user |
| 100,000-character note freezes the web view | Medium | Medium | Measured in M2; report the limit; P2 may need a document size rule |
| Editor and Yjs binding lose text under concurrent edits | Low-Medium | High | Automated merge tests (M3) plus device tests; no-go if text is lost |
| Dictation cannot insert at the cursor in the web view | Medium | Medium | Test in M4 with the web-view message bridge; report as a limit if it only appends |
| OS speech recognizer sends audio to the vendor | Medium | Medium | Not blockable in P1; record observable behavior in the report for the consent notice in P7 |
| No GitHub remote, so CI cannot run | Medium | Low | Write the workflow; prove the same commands locally; note that CI is unproven until a remote exists |
| Tooling friction (Android emulator, Expo, USB debugging) eats the timebox | Medium | Medium | Set up the emulator and phone in M1/M2; stop and ask if blocked more than a day |
| Library claims in 02-options.md are unverified | Medium | Medium | Verify versions, licences and Yjs support when picking packages; record in the report |
| Spike code or the unauthenticated dev server persists into later phases | Medium | High | PB1, PB2: label them throwaway; P3a starts by removing or locking down the dev server; the report lists what to delete |
| Package installs bring vulnerable or unmaintained dependencies | Low-Medium | Medium | Check maintenance and licence of each editor package; pin versions |

No risk is accepted on the user's behalf.

## Rollout and rollback
- Rollout: none. Nothing is deployed; the spike runs on the developer's PC, the emulator and the phone. The dev server listens only on the local network.
- Rollback: the spike is throwaway. Delete `apps/server` dev server and the spike schema; keep the monorepo skeleton and CI. There is no stored user data to restore.

## Definition of done
| AC | Verified by | Milestone |
|----|-------------|-----------|
| FR1.AC1 | command: fresh install then workspace listing | M1 |
| FR1.AC2 | commands: lint, typecheck, test pass | M1 |
| FR1.AC3 | CI run or local secret-scan run that fails on a planted fake secret | M5 |
| FR1.AC4 | check: no `.env` or secrets in the tree; `.env.example` names only | M1, M5 |
| FR2.AC1 | manual on phone + test for the formatting model | M2 |
| FR2.AC2 | manual on phone | M2 |
| FR2.AC3 | manual on phone with measurement noted | M2 |
| FR2.AC4 | manual on phone with Telex and VNI | M2 |
| FR3.AC1 | automated test + manual (phone + emulator) | M3 |
| FR3.AC2 | automated test + manual (phone + emulator) | M3 |
| FR3.AC3 | manual on phone | M3 |
| FR3.AC4 | automated test | M3 |
| FR4.AC1 | manual on phone (English) | M4 |
| FR4.AC2 | manual on phone (Vietnamese) | M4 |
| FR4.AC3 | manual on phone (permission denied) | M4 |
| FR5.AC1 | document in this folder | M6 |
| FR5.AC2 | document in this folder | M6 |
| FR5.AC3 | process: stop and ask on no-go or conditional go | M6 |

Phase done: every row has evidence, the report exists with a decision, and ROADMAP.md P1 is marked `done` only after the verify stage.

## Environment and access
- Needs: Node.js 22 LTS, pnpm, Android Studio with an emulator on the PC, the real Android phone with USB debugging, Expo tooling, internet for package installs. A GitHub remote only if CI is to run for real.
- Must not touch: `.env*` files; any real notes or accounts; production services (none exist).
- The folder is not a git repository. Creating one is a task for the tasks stage and is outside the spike if you prefer to do it yourself.
