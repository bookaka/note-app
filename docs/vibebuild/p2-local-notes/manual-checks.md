# Manual checks (P2 local-first notes)
Evidence only: test notes, no real data. Run by Claude through adb on 2026-11-14/15.

## Environment
- PC: Windows 11, Node 25.9.0, pnpm 12.16.1.
- Emulator: Medium_Phone_API_37.0 (Android 17, API 37), Expo Go for SDK 58. Metro: `CI=1 npx expo start --go --port 8081 --clear` in `apps/mobile`, reached through `adb reverse tcp:8081 tcp:8081`.
- Airplane mode was turned on after the app had loaded its bundle and stayed on for every check from the 100k note onwards (R3.AC1). P2 makes no network calls at all.
- Screenshots s1–s37 stayed in the session scratchpad (not committed: they are throwaway evidence).

## Results
| Check | AC | Result | Notes |
|-------|----|--------|-------|
| App opens on the note list, empty state shown | R1.AC1 | PASS | |
| Home → ＋ → type: the note editor opens and typing starts | R1.AC1 | PASS | at most 3 taps |
| Body text saved and found by search ("xyz") | R1.AC2 | PASS | |
| Force-stop 1.2 s after typing "KILLTEST", reopen: the text is there | R3.AC4, R7.AC3 | PASS | `am force-stop`, no flush on exit |
| Full app restart: notes, folders, tags all still there | R3.AC4 | PASS | |
| Folder "Work" and subfolder "ProjectX"; tree expands in the drawer; a note created inside ProjectX | R1.AC2 | PASS | |
| Move a note into ProjectX (count goes to 2) | R1.AC2 | PASS | |
| Tags: "Meeting" saved as "meeting", shown on the row and in the drawer | R1.AC2 | PASS | |
| Search "tieng viet" (no diacritics) finds a note with "tiếng Việt" | R1.AC2 | PASS | |
| DEV "100k" note (100,000 characters, written through the store) opens, scrolls, accepts typing | R1.AC6 | PASS | opens and scrolls within about 6 s on the emulator; a word typed into it ("ZEBRAWORD") is then found by search |
| Delete folder Work: confirm dialog in Vietnamese with the note count (1) → trash shows the branch "Còn 30 ngày · 1 ghi chú" → restore brings the branch back | R1.AC2, R3.AC1 | PASS | |
| ＋ then back with nothing typed: no empty note left in the list | Review Focus 3 | PASS | |
| Language switch to Vietnamese in Settings: every screen (list, drawer, editor menu, dialogs, trash, settings) changes | R1.AC5 | PASS | English checked first, then Vietnamese |
| Search engine on the device | — | FTS on | Settings DEV line "FTS on" |
| Rich text: heading, bold, bullet list, checkbox typed with the toolbar; kept after a force-stop | R1.AC4 | PASS | re-run 2026-11-15 in the fix pass |
| Pasting the 105,939-character P1 fixture | R1.AC6 | NOT RUN | adb cannot paste that much; the DEV generator covers size (see ledger ruling) |
| Vietnamese typing with Telex/VNI on a real phone | R1.AC2 | NOT RUN | accepted risk (user: build P2 and accept the risk); still open from P1 |

## Things seen along the way
- A first search for "BIGEDIT" missed: the word was typed into the middle of another word, and search matches word prefixes. Typed as its own word it was found. Not a bug.
- Metro warned of a require cycle `notes.ts → search.ts → notes.ts`; fixed by moving `indexNote` into `search-index.ts`. The warning was gone after a clean restart.
- Metro shows `[Reanimated] Dependencies should only be used on the web` warnings, from the drawer library; harmless.
- Expo Go draws its own floating "Tools" button over the app. It exists only in Expo Go, not in a real build.

## Fix pass (2026-11-15, emulator, airplane mode on)
| Check | Result | Notes |
|-------|--------|-------|
| ＋ while #meeting is shown: the new note carries #meeting and is listed there at once | PASS | still there after a force-stop |
| ＋ then Delete in the menu: the empty note goes to the trash ("Không tiêu đề · Còn 30 ngày") | PASS | before the fix it was erased |
| ＋ then back with nothing typed: no empty note left | PASS | |
| Language switch Vietnamese → English → Vietnamese updates the screen at once | PASS | after the re-render change |
| Metro log: no errors, no require-cycle warning | PASS | |
