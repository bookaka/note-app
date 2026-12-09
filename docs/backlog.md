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

## Housekeeping
- `docs/vibebuild/ROADMAP.md` still says "phone checks open" for several phases and "web sync not run against a server"; re-check and update.
- Play Console steps only the owner can do are in `docs/play-store.md`.
