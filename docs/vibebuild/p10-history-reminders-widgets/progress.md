# P10 progress

Status: built on 2026-11-24. Android widget verified by prebuild; iOS widget code written, not built
(needs macOS or an EAS build).

## Version history (H1–H6)
- Migration `0017_note_versions.sql`: `note_edit_sessions` (one row per note) and `note_versions`.
- `bodysync`: every accepted update rolls the session; the first update after 10 minutes of quiet
  saves the state before it as a version (merged snapshot + updates, 200-character preview, authors)
  and keeps the newest 50. `PruneVersions` (purge loop) drops versions older than 90 days; purging a
  note drops its history.
- API: `GET /v1/notes/{id}/versions`, `GET /v1/notes/{id}/versions/{version_id}` (Read permission,
  404 for anyone else). OpenAPI, contract and grant-lint lists updated; TS types regenerated (58 ops).
- App: note menu "Version history" (signed in, note on the server) → list (time, authors, preview) →
  open a version → "Restore" replaces the text in the open editor as one local edit
  (`DocHost.restore`), synced like typing; edits made meanwhile on other devices are kept.
- Tests: `versions_integration_test.go` (session end, authors, state, permissions, cap 50, purge);
  `src/versions.test.ts` (restore as one update, merge with concurrent edits, listener routing).

## Reminders (R1–R4)
- Local SQLite schema v5: `reminders` (note, time, repeat none/daily/weekly; cascades with the note).
- `src/reminders.ts` `reconcileReminders` makes scheduled notifications match the rows exactly
  (runs at start and 1.5 s after any store change), so deleted/purged/revoked/signed-out notes are
  never announced. `src/expo-reminders.ts` is the expo-notifications scheduler; the permission is
  asked at the first reminder. Tapping a notification opens the note.
- UI: note menu "Remind me" → presets (in one hour, tonight, tomorrow morning, next Monday), a picked
  date/time, repeat choice, list with remove; "kept on this device only" is stated.
- Tests: `src/reminders.test.ts` (schedule/cancel, trash/restore/purge, past times, presets).

## Widgets (W1–W6)
- Schema v5 `widget_notes` (pins, cascade). Note menu "Show on widget" / "Remove from widget".
- `src/widget-data.ts` builds the snapshot: open task items of pinned notes (or recent notes that have
  some), max 3 notes / 8 items, labels in the app's language. Tested against bodies made by the real
  editor schema.
- Android: `react-native-android-widget` (plugin in app.json, task handler registered in
  `index.js`, drawing in `src/widgets/todo-widget.tsx`); snapshot file in the app's documents;
  tap a note → `notespike://note/<id>`. `expo prebuild` generates the receiver and provider.
- iOS: `targets/todos` (WidgetKit, Swift) via `@bacons/apple-targets`; the app writes the snapshot to
  the App Group `group.dev.note.spike` through `ExtensionStorage` and reloads `TodosWidget`.
- Read-only for now (W5). The snapshot holds titles and item text on the device only; after sign-out
  it shows the guest space's notes.

## Needs the user / next
- Build a development client (`eas build --profile development` or `npx expo run:android`) to try
  the widget and notifications on a phone; Expo Go cannot run them.
- iOS: an Apple team id, the App Group registered for the final bundle id (rename with P9).
