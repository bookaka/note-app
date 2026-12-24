# Backlog (decided to do later)

Noted 2026-12-09. Order is a suggestion, not a promise.

## Needs a decision first
- Whether the Data safety form declares the notes chat as "shared" with Google (see `docs/play-store.md`).

## Not built
- iOS: never built or run. The JavaScript bundle and the generated Xcode project (`expo prebuild`) are checked;
  the app itself needs EAS Build (ready, see `docs/ios-build.md`) or a Mac, and an Apple Developer account (`ios.appleTeamId`
  in `app.json` for the widget).
- "Share with the whole team" button (deferred in the design).

## Built but never checked for real
- Added 2026-12-23. Accounts by email with a real mail service (checked end to end with a stand-in one), and the
  phone screens for it. Phone push: no part of it ran on a phone (it needs an Expo project, Firebase and Apple
  keys, see `docs/runbook.md`); the server side and the choice of what to do with a push have unit tests. On the
  phone, the history of a repeating task, the order of the notes and the search in the pickers were not seen on a device.
- Screens: Related notes, "Add as a task", "Add N tasks", Delete account (phone and web).
- Widget: the "late" and "no tasks" states, the periodic refresh (needs `expo prebuild`), camera attach, an arm64 device.
- Reminder delay on a phone in deep sleep, now that exact alarms are off.
- The notes chat with a real Gemini key (`CALMNOTE_CHAT_EVAL=1 ... go test ./internal/ai -run TestChatQualityWithGemini -v`).
- VPS memory with the embedding service (`deploy/production/check.sh` watches it once the timer is on).
- Web e2e after the latest changes (`E2E_CHANNEL=msedge node scripts/web-e2e.mjs`).
- Added 2026-12-09. Checked on an Android 15 emulator (x86_64 debug build): the scan from the photo
  library (title, bullets, photo in the note), the Places screen, the place in the task sheet, the
  in-app location explanation, the phone's "Allow all the time" step, the system accepting the
  region, and the database upgrade. Not checked:
  - The system reporting a real enter or exit: tried again with a stepped route away from and back to
    the place (in the background, 20 s per point); the emulator still sent nothing. The notification is only
    covered by a unit test of the handler. Try a real phone.
  - Vietnamese text: ML Kit has no Vietnamese model, so `src/vi-fix.ts` repairs its output (a stray letter
    where a vowel with marks was, a dropped vowel, a price's "đ") and `src/vi-tone.ts` re-picks a tone or
    mark by the neighbouring words (a small syllable-pair model, `scripts/vi-lm/`). On 38 made-up images:
    wrong characters 5.8% to 4.1%, right words 78% to 85%, English and the 164 true lines untouched. The
    tone step is deliberately timid (a swap must be e^9 times likelier): it repairs 71% of tone errors put
    into held-out Wikipedia text and changes 0.07% of correct syllables; it was built from only ~100k
    syllables of encyclopaedic text, so a bigger, more casual corpus would let it do more.
    Compared and rejected: Tesseract `vie`, PaddleOCR v5/v6 (drops marks), image clean-up before reading.
  - Handwriting and receipts (made-up: hand-drawn marks on cursive fonts, faded crumpled prints): ML Kit
    reads the letters but not hand-drawn marks (wrong characters 16.5% with, 6.8% without marks counted),
    and on a receipt it hands back the item names and the prices as separate blocks, so a price ends up
    far from its item. The text API gives strings only, no positions, so pairing them again needs a
    different recognizer call. No real photographed handwriting or receipt was available to test.
  - The import of Google Keep, Evernote, Apple Notes (html/txt) and Todoist files: unit and web e2e
    tested with hand-made samples, never with a real export (check the Todoist PRIORITY meaning).
  - The merged release manifest was read after `expo prebuild`: `ACCESS_BACKGROUND_LOCATION` present,
    `FOREGROUND_SERVICE_LOCATION` absent. Test location on the emulator with `adb emu geo fix <lng> <lat>`
    (it only answers when the app asks for high accuracy).
- Reminders by place needs the Play background-location declaration and video (`docs/play-store.md`).
  Places are kept on the phone only (decided): another device has to set its own.

## Housekeeping
- `docs/vibebuild/ROADMAP.md` still says "phone checks open" for several phases and "web sync not run against a server"; re-check and update.
- Play Console steps only the owner can do are in `docs/play-store.md`.
