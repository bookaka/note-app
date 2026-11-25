# P14 - UI redesign and day checklist

Status: built on the Android emulator (iOS glass path written, not built). Not committed.

## What changed
- Four tabs under a floating glass bar: Checklist (default), Calendar, Notes, Search. Settings
  (language, theme, default reminder, account) is a sheet opened from the avatar.
- Tasks: a new personal item kind `task` (migration 0020, server validation in `useritems`,
  OpenAPI enums). A task has a day, optional start and end time, a reminder (minutes before
  start), repeat (none, daily, weekly), a list, a priority, and an optional link to a note item.
- Checklist items inside a note stay the source of truth for linked tasks. The clock button on
  an item opens the task sheet with the item text; a chip shows the time on the item.
- Quick add parses Vietnamese and English ("goi khach 9h-10h ngay mai #cong-viec !"), with or
  without diacritics.
- Two languages (system, Vietnamese, English) and three themes (system, light, dark) switchable in
  Settings. The editor WebView follows the theme over the bridge.
- Liquid glass: system glass on iOS 26 (`expo-glass-effect`), system blur on older iOS, and on
  Android a tinted surface with a reflective SVG rim.

## Decisions
- Android does not use native blur. `expo-blur` on Android needs a BlurTargetView, and glass drawn
  inside the target recursed in the renderer. The glass is tinted and opaque enough to read.
- The main screens are plain routes under a `Slot` with the bars floating above.
- Each Glass and each Screen wash gets its own SVG gradient id (shared ids picked the wrong
  gradient) and the SVG stops carry alpha as `stopOpacity` (Android ignores alpha in a color).

## Local tooling notes
- Metro's file watcher does not push changes on this Windows machine. After editing, restart Metro
  (`node ../../node_modules/expo/bin/cli start --dev-client --port 8081 --clear` with `CI=1`) and
  relaunch the app; otherwise the emulator keeps running an old bundle and old crashes look new.
- A crash of the form "RenderThread SIGSEGV, prepareTreeImpl" repeated hundreds of times came from
  the old Android blur code, not from navigation.

## Checks run
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (400 JS tests), `go vet`, `go test ./...`, and the
  Go integration tests for user items (run against the compose test database).

## Follow-up pass
- Editor: square ticks; an item with a task shows its time and reminder on its own line under the
  text (the bridge badge carries an optional `remind` text).
- Older screens (teams, ask, trash, notices, sign-in, templates, team, share, history, comments,
  search bar, lock gate) take their colors from the palette, so dark mode reads. Dialogs use
  neutral colors that work on both. The palette has a new `border` color.
- Task rows swipe: one way reveals Done, the other reveals Delete (a tap, not a full swipe).
  Overdue tasks have a "Move to today" action on the Checklist.
- Sheets scroll to their last row (the scroll view now shrinks to the sheet), and the task sheet
  no longer opens the keyboard when the title comes from a note item.
- The old per-note reminder screen is removed; existing note reminders still fire.

## Not done
- iOS build and a visual pass of the iOS glass.
- Widget snapshot from tasks (it still reads note checklist items).
- Drag to reorder, and an undo after deleting a task.
