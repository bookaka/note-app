# P2 Local-First Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A usable single-device note app (folder tree, tags, search, trash, Vietnamese and English) on a crash-safe, sync-ready SQLite store, built on the P1 editor.

**Architecture:** A synchronous data layer (`apps/mobile/src/store/`) over a tiny `Db` interface with two adapters: `expo-sqlite` on the device and `node:sqlite` in tests, both running the same SQL. Screens (Expo Router: a stack with a drawer inside) read through a `LocalStore` facade that notifies subscribers after every write. Note bodies stay Yjs: `DocHost` appends incremental updates to SQLite instead of rewriting a key in AsyncStorage.

**Tech Stack:** Expo SDK 58 in Expo Go, React Native 0.88, Expo Router, `expo-sqlite` (sync API), SQLite FTS5, Yjs 13, TipTap editor in a WebView (from P1), `expo-localization`, `@react-navigation/drawer`, Zustand, Vitest with `node:sqlite` (Node 25).

**Spec:** `docs/vibebuild/p2-local-notes/design.md` (approved by the user 2026-11-14).

**Commits:** the project's working agreement is "commits: never" (there is no repository); every task ends with a verification step instead of a commit.

## Global Constraints
- Runs in Expo Go: no library that needs a custom native build.
- The P1 editor and the shared CRDT schema (`packages/shared/src/doc-schema.ts`, fragment `content`) are unchanged.
- Ids are client-generated UUID v4 (`expo-crypto` `randomUUID` on the device, `crypto.randomUUID` in tests).
- Limits (match the server contract): title ≤ 500 characters, tag ≤ 64 characters, ≤ 50 tags per note; folder name 1 to 200 characters (new; the server gets the same in P3a-app).
- Every record has `version` (0 = never synced), `created_at`, `updated_at`, `deleted_at`, `purge_after` (milliseconds since epoch, UTC).
- Every row has `space`; P2 writes only `'guest'`.
- Restore window: 30 days (`purge_after = deleted_at + 30 * 24 * 3600 * 1000`).
- Every change to notes or folders writes its outbox row in the same transaction; body updates are tracked by `pending = 1` on their rows.
- Every user-visible string comes from the catalogs in `apps/mobile/src/i18n/`; Vietnamese and English must have the same keys and placeholders.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm secret-scan` pass after every task.

## Review Focus
1. Search text with FTS syntax in it (`"`, `*`, `-`, `(`, `NEAR`, `AND`, a lone `'`): must never throw; treated as plain words. Test in Task 5.
2. Moving a note or a folder into a folder that is in the trash, or a folder into its own branch: refused with a typed error, nothing changes. Tests in Tasks 3 and 4.
3. A new note left with no title and an empty body (the user taps ＋ then goes back): discarded instead of piling up as "Empty note" rows; one that was never synced leaves no outbox row behind. Test in Task 4.
4. A failure between statements of a write (body row written, search row not): nothing of it remains. Test in Task 5 (a fault injected through the `Db` wrapper).
5. Names at the limits and with unusual characters ("/", emoji, 200-character folder name, Vietnamese with combining marks typed as NFD): stored and found; one character over a limit is refused. Tests in Tasks 2 and 3.

---

### Task 1: Database interface, adapters and schema v1

**Files:**
- Create: `apps/mobile/src/store/db.ts`, `apps/mobile/src/store/node-db.ts` (tests only), `apps/mobile/src/store/expo-db.ts`, `apps/mobile/src/store/schema.ts`
- Test: `apps/mobile/src/store/schema.test.ts`
- Modify: `apps/mobile/package.json` (add `expo-sqlite` with `npx expo install expo-sqlite` from `apps/mobile`)

**Interfaces:**
- Produces:
  - `type SqlValue = string | number | null | Uint8Array`
  - `interface Db { exec(sql: string): void; run(sql: string, ...params: SqlValue[]): { changes: number }; all<T>(sql: string, ...params: SqlValue[]): T[]; get<T>(sql: string, ...params: SqlValue[]): T | undefined; tx<T>(fn: () => T): T }` — `tx` commits when `fn` returns and rolls back when it throws (nested calls join the outer transaction).
  - `openNodeDb(path = ":memory:"): Db` (node-db.ts), `openExpoDb(name = "notes.db"): Db` (expo-db.ts, `openDatabaseSync`, `runSync`, `getAllSync`, `getFirstSync`, `withTransactionSync`).
  - `SCHEMA_VERSION = 1`; `migrate(db: Db): { fts: boolean }` — WAL, foreign keys on, creates tables (below), sets `PRAGMA user_version`; returns whether FTS5 was available.
  - Tables: `folders(id TEXT PK, space TEXT, parent_id TEXT NULL REFERENCES folders, name TEXT, version INT, created_at INT, updated_at INT, deleted_at INT NULL, purge_after INT NULL, deleted_with TEXT NULL)`, `notes(id TEXT PK, space, folder_id NULL REFERENCES folders, title TEXT, tags TEXT /* JSON array */, version, created_at, updated_at, deleted_at, purge_after, deleted_with)`, `note_bodies(id INTEGER PK AUTOINCREMENT, note_id REFERENCES notes ON DELETE CASCADE, data BLOB, pending INT)`, `note_text(note_id PK REFERENCES notes ON DELETE CASCADE, text TEXT)`, `outbox(id INTEGER PK AUTOINCREMENT, space, entity TEXT CHECK IN ('note','folder'), entity_id TEXT, op TEXT CHECK IN ('create','update','move','delete','restore','purge'), payload TEXT, idempotency_key TEXT UNIQUE, created_at INT)`, `settings(key TEXT PK, value TEXT)`, and the search table `search(note_id UNINDEXED, title, body, tags)` as `fts5(... tokenize = 'unicode61')` when available, else a plain table with the same columns. `deleted_with` holds the id of the folder whose deletion trashed the row (null when deleted on its own).

- [ ] **Step 1: Write the failing tests** in `schema.test.ts`: `migrate creates every table and sets user_version 1`; `migrate twice is a no-op`; `tx rolls back everything when fn throws` (insert a folder, throw, the row is gone); `nested tx joins the outer one`; `foreign keys are enforced` (a note with an unknown `folder_id` is refused); `migrate reports fts true on node:sqlite`.
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/store/schema.test.ts` — expected FAIL (modules missing).
- [ ] **Step 3: Implement** `db.ts`, `node-db.ts` (`DatabaseSync`; `tx` via `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` with a depth counter), `schema.ts`, and `expo-db.ts` (same contract; it cannot be unit-tested, it is exercised on the emulator in Task 10). `migrate` probes FTS5 with `CREATE VIRTUAL TABLE ... USING fts5` inside a try.
- [ ] **Step 4: Run** the test file — expected PASS; then `pnpm typecheck` and `pnpm lint` clean.

### Task 2: Folding, names and tags

**Files:**
- Create: `apps/mobile/src/store/text.ts`
- Test: `apps/mobile/src/store/text.test.ts`

**Interfaces:**
- Produces: `fold(text: string): string` (NFC→NFD, remove `\p{M}`, `đ→d`, `Đ→d`, lower case, collapse whitespace); `searchTokens(query: string): string[]` (folded words of letters and digits only, empty tokens dropped); `cleanName(name: string): string` (trim, collapse spaces, NFC; throws `InvalidNameError` when empty or > 200 characters); `cleanTags(tags: string[]): string[]` (trim, NFC, lower case, drop empties, de-duplicate by `fold`, throws `InvalidTagError` when one is > 64 characters or there are > 50); `cleanTitle(title: string): string` (NFC, throws `InvalidTitleError` when > 500 characters); `compareNames(a: string, b: string): number` (`Intl.Collator("vi", { sensitivity: "base", numeric: true })`).

- [ ] **Step 1: Write the failing tests:** `fold("Kế hoạch HỌP") === "ke hoach hop"`; `fold("Đà Nẵng") === "da nang"`; `fold` of the same word typed as NFD equals the NFC one; `searchTokens('"ke* (hop) -AND NEAR')` equals `["ke", "hop", "and", "near"]`; `cleanName` keeps `"A/B 🎉"`, accepts exactly 200 characters and throws on 201 and on `"   "`; `cleanTags(["Họp", "họp ", "HOP"])` equals `["họp"]`; 51 tags throw; a 65-character tag throws; `compareNames` sorts `["b", "Ă", "a", "Â", "đ", "d"]` as `["a", "Ă", "Â", "b", "d", "đ"]`; folder "Mục 2" sorts before "Mục 10".
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/store/text.test.ts` — FAIL.
- [ ] **Step 3: Implement** `text.ts`.
- [ ] **Step 4: Run** — PASS.

### Task 3: Folder tree

**Files:**
- Create: `apps/mobile/src/store/context.ts`, `apps/mobile/src/store/outbox.ts`, `apps/mobile/src/store/folders.ts`
- Test: `apps/mobile/src/store/folders.test.ts`, `apps/mobile/src/store/test-support.ts` (`makeTestStoreContext(now?: () => number): StoreContext` on `openNodeDb()` after `migrate`)

**Interfaces:**
- Consumes: `Db`, `migrate` (Task 1); `cleanName`, `compareNames` (Task 2).
- Produces:
  - `interface StoreContext { db: Db; space: string; now: () => number; newId: () => string; fts: boolean }` (`fts` from `migrate`; `makeTestStoreContext(now?, { fts? })` can force it off)
  - `recordOutbox(ctx, entity: "note" | "folder", entityId: string, op: OutboxOp, payload: object): void` (key `${op}-${entityId}-${randomId}`); `pendingOutbox(ctx): OutboxRow[]`
  - `interface Folder { id: string; parentId: string | null; name: string; version: number; createdAt: number; updatedAt: number; deletedAt: number | null }`
  - `interface FolderNode extends Folder { children: FolderNode[]; noteCount: number }` (live notes directly inside)
  - `createFolder(ctx, name: string, parentId: string | null): Folder`; `renameFolder(ctx, id, name): Folder`; `moveFolder(ctx, id, parentId: string | null): Folder`; `folderTree(ctx): FolderNode[]` (live folders only, children sorted by `compareNames`); `folderBranch(ctx, id): string[]` (the folder and every descendant); `deleteFolder(ctx, id): void`; `restoreFolder(ctx, id): void`; `purgeFolder(ctx, id): void`
  - Errors: `FolderNotFoundError`, `FolderCycleError`, `FolderInTrashError`

- [ ] **Step 1: Write the failing tests:** create nested folders and get the tree in name order with note counts; rename writes one outbox `update` row and changes `updated_at`; moving a folder under its own child throws `FolderCycleError` and changes nothing; moving under a trashed folder throws `FolderInTrashError`; `deleteFolder` trashes the branch: every subfolder and every live note inside gets the same `deleted_at`, `purge_after = deleted_at + 30 days` and `deleted_with = id`, and an outbox `delete` row for every folder and note of the branch (the server deletes notes one by one); notes and subfolders deleted earlier on their own keep their own `deleted_with` and get no new row; `restoreFolder` brings back exactly the rows with `deleted_with = id` (not those deleted on their own) with a `restore` row for each; restoring a folder whose parent is in the trash puts it at the top level; `purgeFolder` removes the branch rows and their bodies for good with a `purge` row for each; every one of these changes happens in one transaction (a fault on the second statement, via a `Db` wrapper that throws on the n-th `run`, leaves the tables unchanged).
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/store/folders.test.ts` — FAIL.
- [ ] **Step 3: Implement** `context.ts`, `outbox.ts`, `folders.ts` (branch via a recursive CTE on `parent_id`).
- [ ] **Step 4: Run** — PASS.

### Task 4: Notes, tags and lists

**Files:**
- Create: `apps/mobile/src/store/notes.ts`
- Test: `apps/mobile/src/store/notes.test.ts`

**Interfaces:**
- Consumes: `StoreContext`, `recordOutbox`, `FolderInTrashError`, `FolderNotFoundError` (Task 3); `cleanTitle`, `cleanTags` (Task 2).
- Produces:
  - `interface Note { id: string; folderId: string | null; title: string; tags: string[]; version: number; createdAt: number; updatedAt: number; deletedAt: number | null; purgeAfter: number | null }`
  - `type Place = { kind: "all" } | { kind: "folder"; id: string | null } | { kind: "tag"; tag: string }`
  - `interface NoteRow extends Note { snippet: string }` (first 120 characters of the body text, from `note_text`)
  - `createNote(ctx, init: { folderId?: string | null; title?: string }): Note`; `updateNote(ctx, id, patch: { title?: string; tags?: string[] }): Note`; `moveNote(ctx, id, folderId: string | null): Note`; `getNote(ctx, id): Note | undefined`; `listNotes(ctx, place: Place): NoteRow[]` (live only, newest `updated_at` first; `{kind: "folder", id}` = notes directly in that folder, `id: null` = top level); `listTags(ctx): { tag: string; count: number }[]` (live notes, sorted by `compareNames`); `deleteNote(ctx, id): void`; `restoreNote(ctx, id): { note: Note; movedToTop: boolean }`; `purgeNote(ctx, id): void`; `discardIfEmpty(ctx, id): boolean`
  - Error: `NoteNotFoundError`

- [ ] **Step 1: Write the failing tests:** create writes the note, an outbox `create` row and `version 0`; update of title and tags writes one outbox `update`; tags are cleaned (Task 2 rules); `listNotes({kind:"tag", tag:"họp"})` finds notes tagged "Họp"; lists are newest first and exclude deleted notes; moving into a trashed folder throws `FolderInTrashError` and changes nothing; `deleteNote` sets `deleted_at`, `purge_after` 30 days later, outbox `delete`; `restoreNote` of a note whose folder is in the trash returns `movedToTop: true` and sets `folder_id` null; `purgeNote` removes the note, its bodies and its text; `discardIfEmpty` on a note with empty title and no body text removes it and, since `version` is 0, also its outbox rows, returning true; on a note with a title it returns false and changes nothing.
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/store/notes.test.ts` — FAIL.
- [ ] **Step 3: Implement** `notes.ts` (tags as a JSON array; tag filter via `json_each`).
- [ ] **Step 4: Run** — PASS.

### Task 5: Bodies and search

**Files:**
- Create: `apps/mobile/src/store/bodies.ts`, `apps/mobile/src/store/search.ts`, `apps/mobile/src/note-text.ts`
- Test: `apps/mobile/src/store/bodies.test.ts`, `apps/mobile/src/store/search.test.ts`, `apps/mobile/src/note-text.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 4; `DOC_FRAGMENT_NAME` from `@note/shared`.
- Produces:
  - `plainText(doc: Y.Doc): string` (note-text.ts: text of every text node of the `content` fragment, one line per block)
  - `loadBody(ctx, noteId): Uint8Array[]`; `appendBody(ctx, noteId, update: Uint8Array, text: string): void` (one transaction: body row with `pending = 1`, `note_text`, the search row, the note's `updated_at`); `compactBody(ctx, noteId): void` (when a note has more than 100 rows: one row of `Y.mergeUpdates`, `pending` = 1 if any merged row was pending)
  - `indexNote(ctx, noteId): void` (rewrites the search row from title, tags and `note_text`, all folded; called by `createNote`, `updateNote`, `appendBody`)
  - `interface SearchHit { note: NoteRow }`; `search(ctx, query: string, scope?: Place): SearchHit[]` (live notes; every token must match as a prefix; `scope` folder means that folder's whole branch; FTS5 `MATCH` with each token quoted as `"tok"*` when `ctx` has FTS, otherwise `LIKE '%tok%'` on the folded columns; at most 200 hits, newest first)

- [ ] **Step 1: Write the failing tests:** `plainText` of the `formatted-sample` fixture equals its expected text with blocks joined by "\n" (fixtures in `apps/api/internal/yjs/testdata`, loaded like `src/yjs-fixtures/fixtures.test.ts` does); `appendBody` then `loadBody` returns the same bytes; a 100,000-character body is appended, loaded and found by a word from its middle in under 1 s; `search("hop")` finds a note whose body says "Cuộc họp", `search("HỌP")` finds one that says "hop", `search("ke hoach")` finds "Kế hoạch tuần" and `search("ke")` too, a deleted note is never found, scope `{kind:"folder", id: parent}` finds a note in a subfolder and not one outside; the Review Focus query `'"ke* (hop) -AND NEAR \''` does not throw; the same assertions pass with FTS forced off (`ctx` built with `fts: false`); a fault on the search write inside `appendBody` leaves no body row, no `note_text` change and the old `updated_at`; `compactBody` after 150 appends leaves one row whose merged state has the same `plainText`.
- [ ] **Step 2: Run** the three test files — FAIL.
- [ ] **Step 3: Implement** `note-text.ts`, `bodies.ts`, `search.ts`.
- [ ] **Step 4: Run** — PASS; `pnpm typecheck` clean.

### Task 6: Trash and expiry

**Files:**
- Create: `apps/mobile/src/store/trash.ts`
- Test: `apps/mobile/src/store/trash.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 5.
- Produces: `interface TrashItem { kind: "note" | "folder"; id: string; label: string; deletedAt: number; daysLeft: number; noteCount: number }` (only items deleted on their own or the top folder of a deleted branch; a folder's `noteCount` counts its branch); `listTrash(ctx): TrashItem[]` (newest deletion first); `purgeExpired(ctx): number` (purges every item whose `purge_after <= ctx.now()`, branches whole, returns how many items).

- [ ] **Step 1: Write the failing tests:** a deleted note and a deleted branch appear once each (the branch's subfolders and notes do not appear separately); `daysLeft` is 30 right after deletion and 1 at 29.5 days (rounded up); `purgeExpired` at 29 days purges nothing, at 30 days purges both and writes their outbox `purge` rows; a restored item is never purged.
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/store/trash.test.ts` — FAIL.
- [ ] **Step 3: Implement** `trash.ts`.
- [ ] **Step 4: Run** — PASS.

### Task 7: LocalStore facade and settings

**Files:**
- Create: `apps/mobile/src/store/index.ts`
- Test: `apps/mobile/src/store/index.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 6.
- Produces: `class LocalStore { constructor(db: Db, opts?: { space?: string; now?: () => number; newId?: () => string }) }` — runs `migrate` and `purgeExpired` in the constructor; exposes every function of Tasks 3 to 6 as a method with the same parameters minus `ctx` (for example `store.createNote(init)`, `store.search(query, scope)`); `subscribe(listener: () => void): () => void` (listeners run after every committed write); `getSetting(key: "language"): string | null`; `setSetting(key: "language", value: "system" | "vi" | "en"): void`. Also `openLocalStore(): LocalStore` in `src/store/open.ts` (`openExpoDb`, `randomUUID` from `expo-crypto`).

- [ ] **Step 1: Write the failing tests:** a listener runs once per write and not for reads or for a write that threw; unsubscribe stops it; the constructor purges an item already past its window (clock injected); settings round-trip; `new LocalStore` on a database migrated earlier keeps its data.
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/store/index.test.ts` — FAIL.
- [ ] **Step 3: Implement** `index.ts` and `open.ts`.
- [ ] **Step 4: Run** — PASS.

### Task 8: Languages

**Files:**
- Create: `apps/mobile/src/i18n/vi.ts`, `apps/mobile/src/i18n/en.ts`, `apps/mobile/src/i18n/index.ts`
- Test: `apps/mobile/src/i18n/i18n.test.ts`
- Modify: `apps/mobile/package.json` (`npx expo install expo-localization`)

**Interfaces:**
- Produces: `vi` as the source catalog (`export const vi = {...} as const`), `en: Record<MessageKey, string>` (a missing key fails `pnpm typecheck`); `type MessageKey = keyof typeof vi`; `type Language = "vi" | "en"`; `resolveLanguage(setting: string | null, deviceTags: string[]): Language` ("vi" when the setting is "vi", or it is null/"system" and the first device tag starts with "vi"; otherwise "en"); `translate(lang: Language, key: MessageKey, params?: Record<string, string | number>): string` (`{name}` placeholders); `formatRelativeDate(lang, ms, now): string` (`Intl.RelativeTimeFormat`); a React hook `useT(): (key, params?) => string` in `index.ts` reading the language from the store setting.
- Keys needed by Tasks 10 to 12 (at least): `allNotes`, `trash`, `settings`, `tags`, `newNote`, `newFolder`, `newSubfolder`, `rename`, `move`, `delete`, `restore`, `deleteForever`, `emptyNote`, `untitled`, `searchPlaceholder`, `noResults`, `topLevel`, `movedToTop`, `daysLeft` (`{count}`), `noteCount` (`{count}`), `language`, `languageSystem`, `confirmDeleteFolder` (`{name}`, `{count}`), `confirmDeleteForever`, `cannotMoveIntoItself`, `folderInTrash`, `nameTooLong`, `tooManyTags`, `addTag`, `about` (`{version}`).

- [ ] **Step 1: Write the failing tests:** every key of `vi` exists in `en` and the reverse; each key has the same `{placeholders}` in both; no value is empty; `resolveLanguage(null, ["vi-VN"]) === "vi"`, `resolveLanguage("system", ["en-US"]) === "en"`, `resolveLanguage("en", ["vi-VN"]) === "en"`; `translate("vi", "daysLeft", { count: 3 })` contains "3"; no app source file under `apps/mobile/app/` contains a string literal shown as text (a test that scans `app/**/*.tsx` for `>[^<{]*[A-Za-zÀ-ỹ]{3,}[^<{]*<` outside `{...}` and fails on a match).
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/i18n` — FAIL.
- [ ] **Step 3: Implement** the catalogs and `index.ts`.
- [ ] **Step 4: Run** — PASS.

### Task 9: DocHost writes to the store

**Files:**
- Modify: `apps/mobile/src/doc-host.ts`, `apps/mobile/src/doc-host.test.ts`

**Interfaces:**
- Consumes: `plainText` (Task 5).
- Produces: `interface BodyPersistence { load(): Uint8Array[]; append(update: Uint8Array, text: string): void }`; `DocHostOptions` becomes `{ bridge: BridgeLike; persistence: BodyPersistence; debounceMs?: number }` (no `store`, no `key`); `DocHost.start()` applies every loaded update; each debounced save appends `Y.mergeUpdates` of the updates since the last save (not the whole state) with `plainText(doc)`; a failed append keeps those updates queued for the next save.

- [ ] **Step 1: Update the tests:** the existing DocHost tests use an in-memory `BodyPersistence`; new tests: two edits within the debounce produce one `append` whose update, applied to a fresh doc with the loaded ones, gives the same text; a throwing `append` loses nothing (the next save appends both batches); `flush()` appends immediately.
- [ ] **Step 2: Run** `pnpm vitest run apps/mobile/src/doc-host.test.ts` — FAIL.
- [ ] **Step 3: Change** `doc-host.ts`.
- [ ] **Step 4: Run** — PASS; `pnpm typecheck` shows only the expected break in `app/index.tsx` (fixed in Task 10).

### Task 10: App shell, drawer and note list

**Files:**
- Modify: `apps/mobile/package.json` (`npx expo install @react-navigation/drawer zustand`; gesture-handler and reanimated are already present), `apps/mobile/app.json` (name "Note", slug unchanged), `apps/mobile/app/_layout.tsx`
- Delete: `apps/mobile/app/index.tsx` (the P1 demo screen; the P1 sync client stays in `src/` for P3a-app)
- Create: `apps/mobile/src/store/provider.tsx` (`StoreProvider`, `useStore(): LocalStore`, `useStoreQuery<T>(read: (s: LocalStore) => T): T` re-running after every write), `apps/mobile/src/ui-state.ts` (Zustand: `place: Place`, `setPlace`, `query: string`, `setQuery`), `apps/mobile/app/(main)/_layout.tsx` (Drawer with custom content), `apps/mobile/src/components/folder-drawer.tsx`, `apps/mobile/app/(main)/index.tsx` (note list), `apps/mobile/src/components/note-row.tsx`

**Interfaces:**
- Consumes: `LocalStore`, `openLocalStore` (Task 7); `useT`, `formatRelativeDate` (Task 8).
- Produces: route `/` (list of the current `place`), drawer items "All notes", folder tree (tap: show folder; chevron: expand/collapse; dot on the current one; note count), tags, Trash (`/trash`), Settings (`/settings`); the ＋ button calls `store.createNote({ folderId })` for the current folder and navigates to `/note/{id}`.

- [ ] **Step 1: Write the failing test** `src/ui-state.test.ts`: the default place is `{kind: "all"}`; `setPlace` replaces it.
- [ ] **Step 2: Run** it — FAIL.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Verify:** `pnpm test`, `pnpm typecheck`, `pnpm lint` pass; `pnpm --filter @note/mobile start` and open the app on the Android emulator in Expo Go: the drawer opens, a folder created in Task 12 is not yet possible, the empty list shows, ＋ creates a note and opens `/note/{id}` (a blank screen until Task 11). Check in the Expo console that `migrate` reported `fts: true`; if it reports false, search still works through the fallback (record which one in `manual-checks.md`).

### Task 11: Note screen

**Files:**
- Create: `apps/mobile/app/note/[id].tsx`, `apps/mobile/src/components/folder-picker.tsx`, `apps/mobile/src/components/tag-editor.tsx`
- Modify: `apps/mobile/app/_layout.tsx` (stack screen for `note/[id]`)

**Interfaces:**
- Consumes: `DocHost` with `BodyPersistence` over `store.loadBody` / `store.appendBody` (Task 9); `store.updateNote`, `store.moveNote`, `store.discardIfEmpty`; the P1 editor WebView (`EDITOR_HTML`, `EditorBridge`) as used by the deleted P1 screen.
- Produces: title field (debounced `updateNote`, 400 ms), editor below it focused on open for a new note, ⋯ menu with "Move" (folder picker showing the tree plus "Top level"; trashed folders not shown) and "Tags" (tag editor: chips, add with existing-tag suggestions, remove), and "Delete" (`deleteNote`, then back). On leaving: `DocHost.flush()`, then `discardIfEmpty`.

- [ ] **Step 1: Verify on the emulator** (UI; no unit test beyond Tasks 4 and 9): type a title and a body, go back, the row shows the title and snippet; reopen, text intact; force-stop the app in Android settings 1 s after typing, reopen, the text is there; ＋ then back leaves no empty row; move to a folder and add a tag, the drawer counts and tag list update.
- [ ] **Step 2: Run** `pnpm test`, `pnpm typecheck`, `pnpm lint` — clean.

### Task 12: Search, folder actions, trash and settings

**Files:**
- Create: `apps/mobile/app/(main)/trash.tsx`, `apps/mobile/app/(main)/settings.tsx`, `apps/mobile/src/components/search-bar.tsx`, `apps/mobile/src/components/folder-actions.tsx`
- Modify: `apps/mobile/app/(main)/index.tsx` (search bar; results replace the list while the query is not empty; a toggle "this folder only" when a folder or tag is the place), `apps/mobile/src/components/folder-drawer.tsx` (long-press opens folder actions)

**Interfaces:**
- Consumes: `store.search`, `createFolder`, `renameFolder`, `moveFolder`, `deleteFolder`, `listTrash`, `restoreNote`, `restoreFolder`, `purgeNote`, `purgeFolder`, `setSetting` and the errors of Tasks 3 and 4 (each shown as its catalog message: `cannotMoveIntoItself`, `folderInTrash`, `nameTooLong`, `tooManyTags`).
- Produces: search as the user types (debounced 150 ms); folder actions: new subfolder, rename, move (folder picker without the folder's own branch), delete (confirm with `confirmDeleteFolder` showing the note count of the branch); trash list with days left, restore (toast `movedToTop` when it applies), delete forever (confirm); settings: language choice (system, Tiếng Việt, English) applied at once, and the about line.

- [ ] **Step 1: Verify on the emulator:** search "hop" finds a note containing "họp" and the reverse; "this folder only" limits to the branch; create, rename, move and delete a nested folder; moving a folder into its child shows the error; restore the branch from the trash; delete forever; switch the language and see every screen change, including dates.
- [ ] **Step 2: Run** `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm secret-scan` — clean.

### Task 13: Evidence and records

**Files:**
- Create: `docs/vibebuild/p2-local-notes/manual-checks.md`, `docs/vibebuild/p2-local-notes/STATUS.md`
- Modify: `docs/vibebuild/ROADMAP.md` (P2 row), `docs/vibebuild/PROJECT.md` (layout: `apps/mobile/src/store`, `src/i18n`)

- [ ] **Step 1: Run and record on the emulator, airplane mode on throughout** (R3.AC1): home → ＋ → type, counted taps (R1.AC1, at most 3); the 105,939-character P1 note pasted into a note: opens, edits, scrolls, timings (R1.AC6); every screen in both languages (R1.AC5); force-stop during typing and reopen (R3.AC4, R7.AC3); search with and without diacritics on real Vietnamese text (R1.AC2); `fts` true or fallback.
- [ ] **Step 2: Write** `manual-checks.md` with what was seen; `STATUS.md` with the outcome, the accepted Telex risk, and the P3a-app follow-up (folders in the API).
- [ ] **Step 3: Run** the full suite: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm secret-scan` — clean.
