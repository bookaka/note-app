# SDD ledger — plan: docs/vibebuild/p2-local-notes/plan.md
Spec: docs/vibebuild/p2-local-notes/design.md. Executor: inline (native), started 2026-11-14.

Setup: Ruling: no git repository and no worktree; the skill's `sdd-workspace`, `task-start` and `task-done` scripts need git, so this ledger lives in the docs folder and each task's test run is recorded here by hand — cost if wrong: none for the code; the record is manual.
Setup: Ruling: no commit steps (working agreement "commits: never"); BASE ranges do not exist — cost if wrong: the final review reads the changed files instead of a diff range.

## Pre-flight (shared interfaces)
| Producer → consumer | Produces / consumes | Finding |
|---|---|---|
| T1 → T3 | `migrate(db) → {fts}` / `StoreContext.fts` | consistent |
| T3 → T4 | `recordOutbox`, `FolderInTrashError`, `StoreContext` | consistent |
| T4 ↔ T5 | T5 says `indexNote` is called by `createNote`/`updateNote` (T4), which come first | Ruling: T4 does not index; T5 adds the `indexNote` calls to `notes.ts` — no behaviour is missing at the end — cost if wrong: none |
| T1 → T4 | `note_text` table for snippets and `discardIfEmpty` | consistent |
| T3/T4/T5 → T6 | branch, purge functions | consistent |
| T1–T6 → T7 | every function minus `ctx` | consistent |
| T5 → T9 | `plainText(doc)` | consistent |
| T9 → T11 | `BodyPersistence` over `loadBody`/`appendBody` | consistent |
| T7/T8 → T10–T12 | `LocalStore`, `useT` | consistent |

## Tasks
Task 1: Ruling: `npx expo install expo-sqlite` failed to spawn pnpm but had written `"expo-sqlite": "~58.0.17"`; `pnpm install` then synced the lockfile (it exits 1 only for the known "ignored build scripts: esbuild") — cost if wrong: none.
Task 1: complete (files: src/store/{db,node-db,expo-db,schema}.ts; tests: `npx vitest run apps/mobile/src/store` → 6 passed; RED seen: module missing; typecheck and lint clean)
Task 2: complete (files: src/store/text.ts; tests: `npx vitest run apps/mobile/src/store/text.test.ts` → 11 passed; RED seen: module missing; lint and typecheck clean)
Task 3: Ruling: purging a branch keeps items that were binned on their own (they move to the top level and stay in the trash) instead of purging them with the branch — the design says restore is per item; purging them silently would cut their 30 days short — cost if wrong: a few extra trash rows.
Task 3: Ruling: `purgeFolder` on a live folder trashes it first, then purges (one transaction) — cost if wrong: none.
Task 3: complete (files: src/store/{context,outbox,folders,test-support}.ts, `SEARCH_PLAIN` exported from schema.ts; tests: `npx vitest run apps/mobile/src/store` → 27 passed; RED seen: module missing; lint and typecheck clean)
Task 4: Ruling: updating, moving or deleting a binned note answers `NoteNotFoundError` for update/move (only delete is a no-op, restore works) — a binned note is not editable in the design — cost if wrong: none.
Task 4: Ruling: `discardIfEmpty` on a note that was synced (version > 0) records a `purge` row instead of deleting outbox rows — the server would otherwise keep it — cost if wrong: none in P2 (everything is version 0).
Task 4: complete (files: src/store/notes.ts; tests: `npx vitest run apps/mobile/src/store` → 35 passed; RED seen: module missing; lint and typecheck clean)
Task 5: Ruling: `appendBody` compacts by itself once a note has more than 100 body rows (the plan only exposed `compactBody`; nothing else would call it) — cost if wrong: one merge per ~100 saves of a note, a few ms.
Task 5: Ruling: `plainText` joins blocks with "\n"; the fixtures' expected text has no separators, so tests compare with newlines removed — cost if wrong: none.
Task 5: Ruling: `getNoteRows(ctx, ids)` added to notes.ts so search returns the same `NoteRow` shape as lists — cost if wrong: none.
Task 5: complete (files: src/note-text.ts, src/store/{bodies,search}.ts, notes.ts indexes on create/update; tests: `npx vitest run apps/mobile/src/store apps/mobile/src/note-text.test.ts` → 58 passed, search runs once with FTS5 and once with the LIKE fallback; RED seen: modules missing; lint and typecheck clean)
Task 6: complete (files: src/store/trash.ts; tests: `npx vitest run apps/mobile/src/store` → 56 passed (4 new trash tests); RED seen: module missing; lint and typecheck clean)
Task 7: Ruling: `Db` gained `close()` (both adapters) so a store on a file can be reopened in tests on Windows (an open file cannot be removed) — cost if wrong: none.
Task 7: Ruling: `discardIfEmpty` and `purgeExpired` notify listeners only when they changed something — cost if wrong: one extra re-read at most.
Task 7: complete (files: src/store/{index,open}.ts; tests: `npx vitest run apps/mobile/src/store` → 60 passed; RED seen: module missing; lint and typecheck clean)
Task 8: Ruling: relative dates use the catalogs' "today"/"yesterday" and `Intl.DateTimeFormat` instead of `Intl.RelativeTimeFormat` (Hermes may not ship RelativeTimeFormat) — cost if wrong: none.
Task 8: Ruling: the React hook `useT` moves to the provider of Task 10 (it needs the store's language setting); `src/i18n` stays free of React so it runs in Node tests — cost if wrong: none.
Task 8: Ruling: the scan for hard-coded screen text skips the P1 demo `app/index.tsx`, which Task 10 deletes; Task 10 removes the skip — cost if wrong: none.
Task 8: complete (files: src/i18n/{vi,en,index}.ts, expo-localization ~58.0.5 added; tests: `npx vitest run apps/mobile/src/i18n` → 5 passed; RED seen: module missing; lint and typecheck clean)
Task 9: Ruling: the plan's test "the appended update is smaller than the whole state" was dropped: 20 one-letter edits merged can be larger than a squashed full state; the test now checks that the log of appends rebuilds the document — cost if wrong: none.
Task 9: Ruling: a stored update that cannot be read is skipped with a warning and the others still load (before: one bad blob meant an empty note) — cost if wrong: none.
Task 9: complete (files: src/doc-host.ts, doc-host.test.ts; tests: `npx vitest run apps/mobile/src/doc-host.test.ts` → 12 passed; RED seen: 7 failing on the old API; typecheck breaks only in app/index.tsx as planned)
Task 10: Ruling: Tasks 10, 11 and 12 were built together (they share the list screen, the drawer and the dialogs) and are verified together on the emulator — cost if wrong: a failure is located by screen, not by task.
Task 10: Ruling: the drawer uses `expo-router/drawer` (it bundles its own drawer; `@react-navigation/drawer` gave a second, type-incompatible copy) and that dependency was removed; `react-native-gesture-handler ~3.3.0`, `react-native-reanimated 4.7.1`, `react-native-worklets 0.13.0` pinned by `expo install` — cost if wrong: none.
Task 10: Ruling: other Expo packages are a patch behind SDK 58 (`expo install --check`: expo 58.0.22 vs ~58.0.25 and five more); not upgraded in P2 (outside its scope) — cost if wrong: an Expo Go mismatch would show on the emulator.
Task 10: Ruling: the P1 editor toolbar showed English words and two spike buttons (sample image, 100k loader); labels are now symbols (same in both languages) and the two buttons are gone (images are P6); the 100k check uses a development-only "DEV · 100k" item in Settings that writes through the real store (`src/dev-tools.ts`, tested) — cost if wrong: toolbar symbols may be less clear than words.
Task 10: Ruling: Android has no text prompt, so folder names use a small dialog (`name-dialog.tsx`); action lists use `menu-sheet.tsx`; store errors map to catalog messages through `errorKey` (tested) — cost if wrong: none.
Task 10: Ruling: the hard-coded-text scan regex was tightened (it matched `=>` arrows); it still flags plain text between tags — cost if wrong: a text written as `{"..."}` inside braces is not caught.
Task 10–12 code: written; `pnpm test` → 165 passed (28 files), lint and typecheck clean. Emulator verification pending.
Task 10: Ruling: `search.ts` re-exported `indexNote` while `notes.ts` imported it from `search.ts` and `search.ts` imported `getNoteRows` from `notes.ts` — Metro warned of a require cycle; `indexNote` moved to `search-index.ts` (search.ts still re-exports it) — cost if wrong: none.
Task 10: Ruling: the R1.AC6 check used the DEV "100k" generator (100,000 characters of real Vietnamese text written through the store) instead of pasting the 105,939-character P1 fixture — adb cannot paste that much text — cost if wrong: the pasted-text path (clipboard into the web view) is not covered by this check.
Task 10: Ruling: Settings shows "FTS on/off" in development builds only, so the device's search mode can be read without a debugger — cost if wrong: none.
Task 10: complete (emulator Medium_Phone_API_37.0, Expo Go; list, ＋ FAB, editor screen, settings; evidence in manual-checks.md; `pnpm test` → 165 passed, lint and typecheck clean)
Task 11: complete (drawer folder tree, folder create/rename/move/delete/restore, note move and tags verified on the emulator in airplane mode; evidence in manual-checks.md; `pnpm test` → 165 passed)
Task 12: complete (search with and without diacritics, folder scope, trash and restore of a branch, language switch on every screen verified on the emulator; evidence in manual-checks.md; `pnpm test` → 165 passed)
Task 13: complete (manual-checks.md, STATUS.md, ROADMAP P2 row, PROJECT.md layout; `pnpm lint`, `pnpm typecheck`, `pnpm test` → 165 passed (28 files), `pnpm secret-scan` → no findings, all exit 0)

## Final review
Final review: self-review (no subagent: the user declined independent reviews to save cost). Read notes, folders, bodies, search, trash, the store facade, DocHost and the list, trash and note screens against the design and the Review Focus. No Critical or Important finding.
Final: Ruling: under React StrictMode the note screen's effect would run start → cleanup → start, and the cleanup's `discardIfEmpty` would delete a brand-new note — Expo Router does not turn StrictMode on and ＋ → type worked on the emulator, so the code stands — cost if wrong: if StrictMode is ever enabled, ＋ opens an empty screen in development.
Final: minor (deferred): ＋ while a tag is shown creates an untagged note at the top level, so it does not appear in the list the user is looking at.
Final: minor (deferred): leaving a note with no title and no body text (for example only empty checkboxes) deletes it for good instead of putting it in the trash.
Final: minor (deferred): errors from ＋ (`createNote` into a folder that is no longer live) and from Delete in the note menu are not caught; both need the folder or note to vanish first, which the screens prevent.
Final: minor (deferred): the 400 ms title save restarts whenever the screen re-renders (body saves re-render it), so while the body is being typed the title is saved on blur or when leaving instead.
Final: minor (deferred): every store write re-renders every mounted screen that reads the store (also through `useT`); fine at P2 sizes, worth a look with thousands of notes.

## Fix pass (2026-11-15, the user asked to fix the deferred minors)
Fix: fixed "＋ while a tag is shown makes an untagged note" — `createNote` takes `tags` (cleaned like updates), the list passes the shown tag — test "create can tag the note (＋ while a tag is shown), cleaned like updates" RED→GREEN; emulator: TagNew created from #meeting shows in #meeting at once and after a force-stop.
Fix: fixed "an empty note left or deleted is erased instead of binned" — `discardIfEmpty` never touches a binned note, and the note screen discards only notes it opened as new (＋) — test "a binned empty note is not discarded: it stays in the trash" RED→GREEN; emulator: ＋ then Delete puts "Untitled · 30 days left" in the trash; ＋ then back still leaves nothing.
Fix: fixed "errors from ＋ and Delete are not caught" — both show the catalog message through `errorKey` — no unit test (screen code; the screens have no React test setup); `errorKey` itself is tested.
Fix: fixed "the title save restarts on every re-render" — the 400 ms timer depends on the title only — no unit test (screen code), checked by reading.
Fix: fixed "every write re-renders every screen" — `useStoreQuery` re-renders only when its query's result changed (`src/store/watch.ts`: `watchQuery`, `sameValue`, `seen`) — tests in watch.test.ts (4) RED (module missing)→GREEN; emulator: lists, tag view and the language switch still update at once.
Fix: Ruling: `@react-navigation/drawer` was still in package.json although Task 10 recorded it removed (no code used it); removed with `pnpm remove` — cost if wrong: none.
Fix: Ruling: the two screen-only fixes (caught errors, title timer) have no failing test first, because the app has no React component test setup and adding one is bigger than the fix — cost if wrong: a regression there is caught only by hand.
Fix: rich text re-checked on the emulator (heading, bold, bullet list, checkbox) and kept across a force-stop.
Fix pass suite: `pnpm lint`, `pnpm typecheck`, `pnpm test` → 171 passed (29 files), `pnpm secret-scan` → no findings.
