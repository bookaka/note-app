# P1 go/no-go report (editor spike): DRAFT, conditional go

Date: 2026-11-04. Written without the phone checks (the user will run them later). Everything marked PASS below was seen on the Android emulator or in unit tests, not on a real phone.

## Verdict
**Conditional go.** The approach (TipTap/ProseMirror in a web view, Yjs doc, app-side persistence and sync) works on the emulator for formatting, images, a 100,000-character note, offline editing, kill-and-reopen, and offline-edit sync. Two things that decide the go are not yet proven: **Vietnamese Telex/VNI typing on a real phone (FR2.AC4)** and **dictation (FR4)**. No result so far argues for switching to editor B. Per PB3, a conditional go means the run stops and the user decides.

## Checklist (what must be covered)
- [x] FR2 formatting, image, 100k note: emulator evidence
- [ ] FR2.AC4 Vietnamese Telex/VNI typing: NOT RUN (adb cannot compose Vietnamese)
- [~] FR3 offline merge: single instance plus scripted second client PASS; two real instances NOT RUN
- [~] FR4 dictation: insert-at-cursor tested in unit tests; speech module and phone checks NOT DONE
- [x] Measured facts (below)
- [x] iOS stated as unproven
- [x] CI stated as unproven
- [x] What to delete or harden from the spike (below)

## Evidence
| Requirement | Result | Where |
|---|---|---|
| FR2.AC1 heading, bold, italic, lists, checkboxes | PASS on emulator; unit round-trip through Yjs PASS | `manual-checks.md`, `editor-model.test.ts` |
| FR2.AC2 image (Vietnamese text inside) | PASS on emulator | `manual-checks.md` |
| FR2.AC3 100k note | PASS on emulator: 105,939 chars inserted in 255 ms, typing stays responsive; round trip under 5 s in unit test | `manual-checks.md` |
| FR2.AC4 Vietnamese typing | NOT RUN | needs phone |
| FR3.AC1 two instances, same paragraph, online | NOT RUN with two real instances; server merge covered by `online-merge.test.ts` | |
| FR3.AC2 offline edits merge after reconnect | Emulator offline edit reached the server and a scripted client read it; two-instance NOT RUN | `manual-checks.md` |
| FR3.AC3 kill while offline, reopen | PASS on emulator (text restored from local storage, then synced) | `manual-checks.md` |
| FR4.AC1-AC3 dictation EN/VI, permission denied | NOT RUN; text insertion at the cursor tested (9 unit tests) | `dictation.test.ts` |

Automated: 66 tests in 12 files pass; typecheck, lint and secret scan are clean.

## Measured facts
- Android System WebView 145.0.7632.218 (emulator, Android 17); Expo Go 58.0.5, SDK 58, React Native 0.88.1.
- Editor bundle inside the web view: 524 KB.
- 105,939 characters inserted in 255 ms.
- State stored with AsyncStorage as one base64 string per note (about 6 MB total default limit on Android).

## Not proven
- **Real phone:** no result at all yet (T8-I4, T10, T12).
- **iOS:** never run (Android only in P1 by decision). Unproven.
- **CI:** the workflow file exists but has never run (no repository). Unproven.
- **Development build:** blocked on this PC by the Windows 260-character path limit (T8-I2). Anything needing native modules (dictation, later SQLite/secure storage checks) is blocked until long paths are enabled (admin) or an EAS cloud build is used.
- **Reviews:** T9, T11 and T13 had no independent review (reviewer agent type unavailable).

## Remove or harden before real use (P3a and later)
1. The dev sync server (`apps/server`) is throwaway: no authentication, memory only, local network only. Remove or lock down at the start of P3a (rule PB2).
2. Rooms are never freed on the dev server.
3. The `isomorphic-webcrypto` shim falls back to `Math.random` outside the app; the product must not keep that fallback.
4. AsyncStorage persistence is a spike choice; P2 designs the real local store.
5. Editor bundle is embedded as a generated string; the real build needs a proper asset pipeline.
6. Image handling uses data URIs only; real attachments are a later design.

## User decision (2026-11-04)
The user accepted the conditional go, skipped the device tests for now, and asked to continue with other work. The open items stay as accepted risks (see `06-verification.md`).

## What I needed from you (kept for the record)
1. Run the phone checks when you can (steps in `manual-checks.md`): Telex/VNI typing, 100k on the phone, two instances online and offline merge. If Vietnamese typing fails, I switch to editor B (T14).
2. Decide how to unblock the development build for dictation: enable Windows long paths (admin) and try again, or use an EAS cloud build. My suggestion: EAS cloud build, because it avoids changing this PC.
3. Then I record the results, upgrade this report to go or no-go, and run verification.
