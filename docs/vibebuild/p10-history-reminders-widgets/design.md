# P10 design: version history, reminders, home-screen widgets

Status: decided autonomously. On 2026-11-24 the user chose (from the feature proposals) version
history, reminders, and home-screen widgets for Android and iOS that show to-do lists outside the app.

## 1. Version history
| # | Decision | Why |
|---|----------|-----|
| H1 | The server keeps versions of a note's body: a full Yjs state saved when an editing session ends (the next update after 10 minutes without one saves the state before it), plus who edited during that session | Compaction merges and deletes old updates, so today nothing older than the snapshot exists; a session is the unit people remember ("before Lan's edit this morning") |
| H2 | Each note has one open editing session row (`note_edit_sessions`: start, last edit, authors); the authors are copied into the version when it is saved | Versions list who edited, without touching `yjs_updates` |
| H3 | At most 50 versions per note, older than 90 days removed by the purge job; purge removes all versions with the note | Storage stays bounded for ~10 users |
| H4 | `GET /notes/{id}/versions` (list: time, authors, preview text, size) and `GET /notes/{id}/versions/{version_id}` (the state), both with Read permission | Anyone who can read a note may see its past, like its present |
| H5 | Restore happens in the app as a new edit: the current text is replaced by the old version's in one Yjs transaction and synced like typing (owner or recipient with Write); nothing is deleted, so a restore can itself be undone by restoring the version before it | No server-side rewrite of history; works offline once fetched |
| H6 | The body only: title, folder and tags are not versioned | They are metadata with last-writer-wins and a change feed |

## 2. Reminders
| # | Decision | Why |
|---|----------|-----|
| R1 | A reminder belongs to a note and this device: "remind me about this note at <time>", with an optional repeat (none, daily, weekly) | Item-level due dates would need a new attribute in the shared Yjs schema (protected area, old apps would drop it) |
| R2 | Local notifications (`expo-notifications`), stored in the local database; no server, works offline; the permission is asked at the first reminder only | No push service (out of scope); the same rule as the microphone (BR9) |
| R3 | Tapping the notification opens the note; reminders of a note that leaves the device (deleted, purged, revoked, sign-out) are cancelled | Never notify about something that is gone |
| R4 | Syncing reminders between one person's devices is left for later | Keeps it local-first and simple; stated in the UI ("on this device") |

## 3. Home-screen widgets (to-dos)
| # | Decision | Why |
|---|----------|-----|
| W1 | The widget shows open checklist items (unchecked task items) from the notes the user pins to the widget (note menu: "Show on widget"); with none pinned, from the most recently edited notes that have open items; at most 3 notes / 8 items | "Quick access to to-do lists" without a new data model |
| W2 | The app writes a small JSON snapshot whenever a pinned note or its body changes (and at start): note id, title, open items, counts | Widgets run outside the app and must not open the database |
| W3 | Android: `react-native-android-widget` (widget drawn from JS, config plugin, works with a development build); tap a note or item → opens the note through the app's deep link | Pure JS, testable on the Android emulator |
| W4 | iOS: a WidgetKit extension in Swift added with `@bacons/apple-targets`; the app writes the snapshot to the shared App Group through its `ExtensionStorage` and asks WidgetKit to reload; tap → deep link | iOS widgets must be native; needs a macOS or EAS build (cannot be built on this Windows PC) |
| W5 | Ticking an item from the widget is left for later | Changing the Yjs body from outside the app needs the app's store and sync; the widget is read-only for now |
| W6 | Snapshots hold note titles and item text on the device only (the widget's storage), removed on sign-out | Privacy: nothing leaves the device |
