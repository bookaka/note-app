# Design: P2, local-first notes on one device
Date: 2026-11-14. Source: ROADMAP row P2; project-plan `01-requirements.md` (R1, R3, R7) and `04-design.md` v5 (app components, guest space, search); the P1 editor spike (`apps/mobile`); the P3a-api contract (`apps/api/api/openapi.yaml`). Decisions in conversation with the user on 2026-11-14 are marked **[user]**; everything else is a proposal of the designer, marked **[proposal]**, which the user saw in the playback and did not object to, or a call left to the builder.

## Intent and why
Turn the P1 editor demo (one screen, one note, AsyncStorage) into a note app that a small team (about 10 people) can use every day on their phones, fully offline, before any server exists. Easy to use matters most: a new user must create and find a note without help. The local data must already have the shape that sync will need in P3a-app (ids, versions, tombstones, an outbox, a guest space), so that sync is an addition later and not a rewrite.

## Goals (the project criteria this phase serves)
- R1.AC1: create, edit and save a note within 3 taps from the home screen.
- R1.AC2: organize notes (folder tree and tags) and find them by text search; a word in a saved note finds that note, with or without Vietnamese diacritics.
- R1.AC4 (rich text part): headings, bold/italic, lists, checkboxes, as the P1 editor already does. Images and attachments are P6.
- R1.AC5: the whole UI in Vietnamese and English.
- R1.AC6: a note of about 100,000 characters opens and stays editable.
- R3.AC1: create, edit, delete and search with no network (there is no network use at all in P2).
- R3.AC4: closing and reopening the app keeps every edit.
- R7.AC3: killing the app mid-write never corrupts the local store.
- R7.AC6 (local part): every note made in P2 lives in a guest space that P3a-app later offers to upload after consent.

## Non-goals
Server, sign-in, sync, sharing (P3a-app, P3b, P4); images and file attachments (P6); voice and dictation (P7); AI (P8); tablet and web layouts beyond what the phone layout gives; the usability check with 3 people (R1.AC3, planned for P9).

## Anti-goals (failure even if it "works")
- A lost or half-written note after a crash or a forced stop.
- The editor or the list freezing on a large note or a few thousand notes.
- A local schema that P3a-app must migrate destructively to sync (for example folders as paths that cannot be renamed safely).
- Search that misses "họp" when the user types "hop", or the reverse.
- Any screen that shows English text when the app is in Vietnamese, or the reverse.

## Constraints
- The app runs in **Expo Go** today (`expo start --go`, Expo SDK 58, React Native 0.88); P2 must keep working there, so only libraries available in Expo Go (no custom native modules).
- The editor stays as built in P1: TipTap/ProseMirror in a WebView, kept in step with a Yjs document in the app (`DocHost`). The shared CRDT schema in `packages/shared` is protected (versioned; no breaking change). **Risk accepted by the user [user]:** Vietnamese Telex/VNI typing on a real phone is still untested (P1 go/no-go); if it fails later, the editor is replaced and the rest of P2 stays.
- Field names and limits follow the server contract where it has them: note id is a client-generated UUID, title at most 500 characters, at most 50 tags of at most 64 characters, server-assigned `version`, 30-day restore window. Folders are new (see below).
- Development PC is Windows with an Android emulator; tests run with Vitest in Node (the repo standard).
- Protected areas from PROJECT.md apply (shared CRDT schema; `.env*`).

## Approaches considered
### Folder model **[user chose A]**
- **A. Folders are their own records** (id, parent, name); a note points to its folder's id. Renaming or moving a whole branch is one change, empty folders exist, names may contain "/". Cost: the server has no folders yet; P3a-app must add folders to the API (table, endpoints, change-log rows) before sync. Chosen.
- B. Store a path in the note's existing `folder` string ("Work/Project X/Meetings") and derive the tree. No server change, but renaming a folder rewrites every note inside (and can split the tree when two devices sync mid-rename), empty folders cannot exist, and the whole path must fit in 200 characters. Rejected.

### Navigation **[user chose 2]**
- 1. Drill-down like a files app (one level per screen, breadcrumb). Simplest on a small screen; rejected by the user.
- **2. A collapsible folder tree in a slide-in drawer, next to the note list.** Faster to jump between branches; also the shape a tablet or web layout would want later. Chosen.
```
☰ Công việc / Dự án X              🔍  ⋯
┌──────────────────┐
│ Tất cả ghi chú   │  Kế hoạch Q4      #ưu-tiên  hôm nay
│ ▾ Công việc      │  Họp kick-off     #họp      hôm qua
│   ▸ Dự án X  ●   │
│   ▸ Họp          │
│ ▸ Cá nhân        │
│ ─────────────    │
│ # Tag            │                               [＋]
│ 🗑 Thùng rác      │
│ ⚙ Cài đặt        │
└──────────────────┘
```

### Technical approach **[proposal]**
- **Chosen:** `expo-sqlite` (works in Expo Go) as the only local store, with SQLite FTS5 for search over diacritic-folded text; note bodies stored as Yjs updates, the same way the server stores them; screens with Expo Router (already used).
- Rejected: WatermelonDB (brings its own sync model, which conflicts with the change-log and Yjs design); op-sqlite (not in Expo Go); keeping AsyncStorage (no transactions, no search, no crash safety across several keys).

## What gets built
### Screens and behaviour
- **Home:** the note list of the current place (a folder, "All notes", a tag, or search results), newest change first, each row with title (or the first line of the body when the title is empty), tags and a relative date. A ＋ button creates a note in the current folder and opens it with the cursor in the body: home → ＋ → type is within 3 taps (R1.AC1).
- **Drawer:** "All notes", the folder tree (expand and collapse; a dot marks the current folder), tags, Trash, Settings. Long-press (or a ⋯ menu) on a folder: new subfolder, rename, move, delete. Moving a folder into itself or its own subfolder is refused. A folder shows its note count. Folders are sorted by name with Vietnamese collation **[proposal]**.
- **Note screen:** a title field above the P1 editor; folder and tags editable from a ⋯ menu (move to folder: a picker showing the tree; tags: add, remove, pick from existing). A note may sit in no folder (top level) **[proposal]**. Saves are automatic (debounced) and survive a forced stop.
- **Search:** one search field over title, body text and tags; results update as the user types; matching ignores diacritics and case ("hop" finds "họp", "Đà" finds "da"), and a word prefix matches ("ke" finds "kế hoạch"). Search covers everything or only the current folder branch or tag **[proposal]**.
- **Trash:** deleted notes and deleted folder branches, with the days left. Restore, and "delete forever". Items older than 30 days are purged when the app starts **[proposal]**, matching the server rule.
- **Deleting a folder** moves the whole branch (subfolders and their notes) to the trash; restoring restores the branch. Restoring a single note whose folder is in the trash puts it at the top level and says so **[proposal]**.
- **Tags:** free text, case-insensitive, at most 50 per note **[proposal, kept by the user]**; a tag list in the drawer filters the notes.
- **Settings:** language (follow the phone, Tiếng Việt, English), and an "about" line with the app version.
- **Language:** every string comes from one Vietnamese and one English catalog; the phone's language is the default **[proposal]**; dates and counts are localized.

### Local data (sync-ready)
- Every record has a client-generated UUID, a `version` (0 = never synced; P3a-app stores the server's), `created_at`, `updated_at`, `deleted_at` and `purge_after`.
- **Spaces:** every row belongs to a space; P2 uses only the guest space. P3a-app adds one space per signed-in account and moves guest notes after consent; sign-out wipes that account's space (R7.AC6).
- **Notes:** id, space, folder id (or none), title, tags, version, timestamps, deleted state.
- **Folders:** id, space, parent id (or none), name, version, timestamps, deleted state.
- **Bodies:** the note's Yjs updates (or one compacted state), written in the same transaction as the note's `updated_at`; the plain text used for search is derived from the Yjs document on save.
- **Search index:** FTS5 rows of folded title, body text and tags, kept in step with every save.
- **Outbox:** every create, change, move, delete, restore and purge (of notes and folders) adds an outbox row in the same transaction as the change, with the idempotency key it will use when sent. Nothing sends in P2; P3a-app drains it.
- **Crash safety:** WAL mode; every multi-row change in one transaction; the schema version in the database (migrations only add, never edit).
- The schema follows the server contract's names and limits for notes. Folders are a **follow-up for P3a-app**: add a folders resource to the API (table, endpoints, change-log rows, owner-only permission) before folder sync.

### Large notes
The P1 editor already edits a 105,939-character note in 255 ms on the emulator. P2 must keep that: saves debounced, search text extracted after a short pause rather than per keystroke, and the list shows only a short snippet.

## Testing and evidence
- Automated (Vitest in Node): the data layer runs the same SQL against a Node SQLite (so it is testable without a phone): folder tree rules (moves, cycles, branch delete and restore), outbox rows for every change in the same transaction, a write interrupted halfway leaves no partial state, search with and without diacritics (real Vietnamese text), trash purge after 30 days with an injected clock, catalogs complete in both languages, a 100,000-character body saved and found.
- Manual on the Android emulator (recorded as in P1): 3 taps to a new note, both languages, the 100k note, a forced stop during typing then reopen, airplane mode throughout.
- No real phone test in this phase (accepted by the user; Telex risk above).

## Left to the builder
The i18n library or a small in-house one; state management (Zustand is the project proposal); styling and icons; the exact SQL, indexes and FTS tokenizer settings; how the body's Yjs updates are compacted locally; the migration mechanism (for example SQLite `user_version`); the Node SQLite used in tests; how the drawer is built (Expo Router drawer or a custom one).

## Calls made by the designer for the user to check
1. A separate title field; the list falls back to the body's first line when it is empty.
2. Notes may sit outside any folder (top level).
3. Folders sorted by name (Vietnamese collation), notes by last change.
4. Deleting a folder trashes its whole branch; restoring a note alone puts it at the top level when its folder is in the trash.
5. Trash purged locally after 30 days at app start.
6. Search can be limited to the current folder branch or tag.
7. Language follows the phone by default.
