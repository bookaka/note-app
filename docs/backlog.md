# Backlog (decided to do later)

Noted 2026-12-09. Order is a suggestion, not a promise.

## Needs a decision first
- **Sign-up and forgotten password.** Today there is no sign-up (an operator creates accounts with
  `api admin bootstrap`) and no password reset by email (only `api admin reset-password`). Needed
  before strangers can use the app from Google Play. Options: invitation codes (no email service
  needed) or open sign-up with email verification (needs a mail service: Resend, SES or SMTP).
- Whether the Data safety form declares the notes chat as "shared" with Google (see `docs/play-store.md`).

## Not built
- iOS: the new UI, widgets and the iOS parts of P12 were never built (`@bacons/apple-targets` is configured only).
- "Share with the whole team" button (deferred in the design).
- Mobile push notifications (the web has Web Push; the phone uses local reminders).

## Built but never checked for real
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
  - Vietnamese text: ML Kit's Latin model read it with some wrong marks ("sắm" as "săm", "đ" as "d",
    "trứng" as "trủứng"). The photo stays in the note so the text can be fixed by hand. The camera
    itself works on the emulator (capture, confirm, "no text found" message for a picture without text).
    A real receipt on a real phone is still unchecked.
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
