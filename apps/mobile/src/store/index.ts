/**
 * LocalStore: the app's single entry to its data. It opens (migrates) the database, purges expired
 * trash, and exposes every store function without the context argument. Listeners run after every
 * committed write, so screens can re-read.
 */
import { appendBody, compactBody, loadBody } from "./bodies";
import type { StoreContext } from "./context";
import type { Db } from "./db";
import * as folders from "./folders";
import * as attachments from "./attachments";
import * as items from "./items";
import * as prefs from "./prefs";
import * as placeStore from "./places";
import * as reminders from "./reminders";
import * as taskStore from "./tasks";
import * as templates from "./templates";
import * as widget from "./widget";
import { allTitles, noteLinks } from "./links";
import { fold } from "./text";
import { ReadCache } from "./read-cache";
import * as notes from "./notes";
import * as pages from "./pages";
import * as styles from "./styles";
import { pendingOutbox } from "./outbox";
import { mergeOutbox } from "./outbox-merge";
import * as remote from "./remote";
import type { RemoteFolder, RemoteNote } from "./remote";
import * as sync from "./sync-store";
import { migrate } from "./schema";
import { search } from "./search";
import * as spaces from "./spaces";
import { listTrash, purgeExpired } from "./trash";
import type { Task, TaskInput } from "../tasks/model";

export type { Folder, FolderNode } from "./folders";
export type { Note, NoteRow, NoteSort, Place } from "./notes";
export { NOTE_SORTS, noteSortOf, sortNotes } from "./notes";
export type { SearchHit } from "./search";
export type { GeoPlace, PlaceTrigger, TaskPlaceLink } from "./places";
export type { TrashItem } from "./trash";
export type { SpaceCounts } from "./spaces";
export type { RemoteFolder, RemoteNote } from "./remote";
export type { PendingBody, SyncWarning } from "./sync-store";
export type { OutboxRow } from "./outbox";
export { GUEST_SPACE } from "./spaces";
export { FolderCycleError, FolderInTrashError, FolderNotFoundError } from "./folders";
export { NoteNotFoundError } from "./notes";
export { PageCycleError } from "./pages";
export type { Style, StyleColor } from "./styles";
export { STYLE_COLORS, STYLE_ICONS } from "./styles";
export { InvalidNameError, InvalidTagError, InvalidTitleError } from "./text";

export type SettingKey =
  | "language"
  | "serverUrl"
  | "voiceConsent"
  | "theme"
  | "defaultRemind"
  | "morningSummary"
  | "planAuto"
  | "reviewReminder"
  | "reviewAt"
  | "earlierHidden"
  | "focusSession"
  | "lastPlanned"
  | "celebrated"
  | "lastNotifAction"
  | "gettingStarted"
  | "geoWords"
  | "diagnostics"
  | "noteSort"
  | "phonePush";
export { InvalidTaskError } from "./tasks";
export type { Task, TaskInput } from "../tasks/model";
export type ThemeSetting = "system" | "light" | "dark";
export type LanguageSetting = "system" | "vi" | "en";

export interface LocalStoreOptions {
  space?: string;
  now?: () => number;
  newId?: () => string;
}

export class LocalStore {
  private readonly ctx: StoreContext;
  private readonly listeners = new Set<() => void>();
  /** Lists many screens (or many rows of one) read: read once after a write, then shared. */
  private readonly reads = new ReadCache();

  constructor(db: Db, opts: LocalStoreOptions = {}) {
    const { fts } = migrate(db);
    this.ctx = {
      db,
      space: opts.space ?? "guest",
      now: opts.now ?? Date.now,
      newId: opts.newId ?? (() => globalThis.crypto.randomUUID()),
      fts,
    };
    purgeExpired(this.ctx);
  }

  /** Whether search uses FTS5 (false: the LIKE fallback). */
  get fts(): boolean {
    return this.ctx.fts;
  }

  /** Goes up with every write: two reads at the same revision give the same result. */
  get revision(): number {
    return this.reads.revision;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `what`: "text" when all it changes is a note's text (typing, which must stay light). */
  private write<T>(
    fn: () => T,
    changed: (result: T) => boolean = () => true,
    what: "all" | "text" = "all",
  ): T {
    let result: T;
    try {
      result = fn();
    } finally {
      this.reads.expire(what);
    }
    if (changed(result)) {
      for (const l of [...this.listeners]) {
        try {
          l();
        } catch (error) {
          console.warn(`store: a listener failed: ${error instanceof Error ? error.name : ""}`);
        }
      }
    }
    return result;
  }

  close(): void {
    this.ctx.db.close();
  }

  // Folders
  createFolder = (name: string, parentId: string | null) =>
    this.write(() => folders.createFolder(this.ctx, name, parentId));
  renameFolder = (id: string, name: string) =>
    this.write(() => folders.renameFolder(this.ctx, id, name));
  moveFolder = (id: string, parentId: string | null) =>
    this.write(() => folders.moveFolder(this.ctx, id, parentId));
  deleteFolder = (id: string) => this.write(() => folders.deleteFolder(this.ctx, id));
  restoreFolder = (id: string) => this.write(() => folders.restoreFolder(this.ctx, id));
  purgeFolder = (id: string) => this.write(() => folders.purgeFolder(this.ctx, id));
  folderTree = () => this.reads.get("folderTree", () => folders.folderTree(this.ctx), "rest");
  folderBranch = (id: string) => folders.folderBranch(this.ctx, id);
  getFolder = (id: string) => folders.getFolder(this.ctx, id);

  // Notes
  createNote = (init: { folderId?: string | null; title?: string; tags?: string[] }) =>
    this.write(() => notes.createNote(this.ctx, init));
  updateNote = (id: string, patch: { title?: string; tags?: string[] }) =>
    this.write(() => notes.updateNote(this.ctx, id, patch));
  moveNote = (id: string, folderId: string | null) =>
    this.write(() => notes.moveNote(this.ctx, id, folderId));
  deleteNote = (id: string) => this.write(() => notes.deleteNote(this.ctx, id));
  restoreNote = (id: string) => this.write(() => notes.restoreNote(this.ctx, id));
  /** Several notes to the trash (or back) as one change, so one Undo brings them all back. */
  deleteNotes = (ids: string[]) =>
    this.write(() =>
      this.ctx.db.tx(() => {
        for (const id of ids) this.skipMissing(() => notes.deleteNote(this.ctx, id));
      }),
    );
  restoreNotes = (ids: string[]) =>
    this.write(() =>
      this.ctx.db.tx(() => {
        for (const id of ids) this.skipMissing(() => notes.restoreNote(this.ctx, id));
      }),
    );
  /** A note purged in the meantime is not a reason to leave the others undone. */
  private skipMissing(fn: () => unknown): void {
    try {
      fn();
    } catch (error) {
      if (!(error instanceof notes.NoteNotFoundError)) throw error;
    }
  }
  purgeNote = (id: string) => this.write(() => notes.purgeNote(this.ctx, id));
  discardIfEmpty = (id: string) =>
    this.write(
      () => notes.discardIfEmpty(this.ctx, id),
      (discarded) => discarded,
    );
  getNote = (id: string) => notes.getNote(this.ctx, id);
  listNotes = (place: notes.Place) =>
    this.reads.get(`notes:${JSON.stringify(place)}`, () => notes.listNotes(this.ctx, place));
  /**
   * The titles of the listed notes, in the list's order (a light listNotes for the [[ menu). Editing a
   * note's text does not read them again: only that note's own place in the order may be behind.
   */
  noteTitles = () => this.reads.get("noteTitles", () => notes.noteTitles(this.ctx), "rest");
  setStyle = (id: string, style: styles.Style | null) =>
    this.write(() => styles.setStyle(this.ctx, id, style));
  listStyles = () => this.reads.get("styles", () => styles.listStyles(this.ctx), "rest");
  /** Every live note with its title, sub-pages too: what a [[link]] can point to. */
  allNoteTitles = () => this.reads.get("allTitles", () => allTitles(this.ctx), "rest");
  /** The note a [[Title]] link opens (titles match without case or accents), null if none. */
  noteIdByTitle = (title: string, exceptId?: string): string | null => {
    const key = fold(title.trim());
    if (key === "") return null;
    return (
      this.allNoteTitles().find((n) => n.id !== exceptId && fold(n.title.trim()) === key)?.id ??
      null
    );
  };
  noteLinks = (noteId: string) =>
    this.reads.get(`links:${noteId}`, () => noteLinks(this.ctx, noteId, this.allNoteTitles()));
  listAllNotes = () => notes.listAllNotes(this.ctx);
  listChildNotes = (parentId: string) => notes.listChildNotes(this.ctx, parentId);
  ancestorsOf = (noteId: string) => pages.ancestorsOf(this.ctx, noteId);
  parentOf = (noteId: string) => pages.parentOf(this.ctx, noteId);
  setParent = (noteId: string, parentId: string | null) =>
    this.write(() => pages.setParent(this.ctx, noteId, parentId));
  listTags = () => this.reads.get("tags", () => notes.listTags(this.ctx), "rest");

  // Bodies and search
  loadBody = (noteId: string) => loadBody(this.ctx, noteId);
  appendBody = (noteId: string, update: Uint8Array, text: string) =>
    this.write(() => appendBody(this.ctx, noteId, update, text), undefined, "text");
  compactBody = (noteId: string) => compactBody(this.ctx, noteId);
  search = (query: string, scope?: notes.Place) => search(this.ctx, query, scope);

  // Trash
  listTrash = () => listTrash(this.ctx);
  purgeExpired = () =>
    this.write(
      () => purgeExpired(this.ctx),
      (n) => n > 0,
    );

  pendingOutbox = () => pendingOutbox(this.ctx);

  // Sync (the engine's side; every write tells listeners so screens follow server changes)
  mergeOutbox = () =>
    this.write(
      () => mergeOutbox(this.ctx),
      (changed) => changed,
    );
  nextOutbox = () => sync.nextOutbox(this.ctx);
  markAttempted = (id: number) => sync.markAttempted(this.ctx, id);
  completeOutbox = (id: number, server: RemoteNote | RemoteFolder | null) =>
    this.write(() => sync.completeOutbox(this.ctx, id, server));
  dropOutbox = (id: number) => this.write(() => sync.dropOutbox(this.ctx, id));
  requeueAtTop = (id: number) =>
    this.write(
      () => sync.requeueAtTop(this.ctx, id),
      (done) => done,
    );
  localVersion = (entity: "note" | "folder", id: string) => sync.localVersion(this.ctx, entity, id);
  refetch = (entity: "note" | "folder", id: string) => sync.refetch(this.ctx, entity, id);
  pendingBodies = (limit: number, noteId?: string, exceptNoteId?: string) =>
    sync.pendingBodies(this.ctx, limit, noteId, exceptNoteId);
  markBodiesSent = (ids: number[]) => sync.markBodiesSent(this.ctx, ids);
  dropPendingBodies = (noteId: string) => sync.dropPendingBodies(this.ctx, noteId);
  recordSyncWarning = (w: { entity: "note" | "folder"; id: string; code: string }) =>
    this.write(() => sync.recordSyncWarning(this.ctx, w));
  syncWarnings = () => sync.syncWarnings(this.ctx);
  applyRemoteNote = (n: RemoteNote) => this.write(() => remote.applyRemoteNote(this.ctx, n));
  applyRemoteFolder = (f: RemoteFolder) => this.write(() => remote.applyRemoteFolder(this.ctx, f));
  /** This account no longer has a shared note (it left it, or the feed said revoked). */
  removeShared = (id: string, warn = true) =>
    this.write(() => remote.removeShared(this.ctx, id, warn));
  removePurged = (entity: "note" | "folder", id: string) =>
    this.write(() => remote.removePurged(this.ctx, entity, id));
  storeRemoteBody = (noteId: string, update: Uint8Array) =>
    this.write(() => remote.storeRemoteBody(this.ctx, noteId, update));
  feedCursor = () => sync.feedCursor(this.ctx);
  applyFeedPage = (changes: sync.FeedChange[], nextCursor: number, openNoteId?: string) =>
    this.write(
      () => sync.applyFeedPage(this.ctx, changes, nextCursor, openNoteId),
      (applied) => applied > 0,
    );
  docQueue = (limit: number) => sync.docQueue(this.ctx, limit);
  // Attachments (P6).
  addAttachment = (a: Parameters<typeof attachments.addAttachment>[1]) =>
    this.write(() => attachments.addAttachment(this.ctx, a));
  getAttachment = (noteId: string, id: string) => attachments.getAttachment(this.ctx, noteId, id);
  pendingUploads = (limit: number) => attachments.pendingUploads(this.ctx, limit);
  markUploaded = (noteId: string, id: string) =>
    this.write(() => attachments.markUploaded(this.ctx, noteId, id));
  dropAttachment = (noteId: string, id: string) =>
    this.write(() => attachments.dropAttachment(this.ctx, noteId, id));
  noteRemoteAttachment = (a: Parameters<typeof attachments.noteRemoteAttachment>[1]) =>
    this.write(() => attachments.noteRemoteAttachment(this.ctx, a));
  markDownloaded = (noteId: string, id: string, localUri: string) =>
    this.write(() => attachments.markDownloaded(this.ctx, noteId, id, localUri));
  referencedFiles = () => attachments.referencedFiles(this.ctx);
  // Reminders and widget pins (P10).
  addReminder = (r: { noteId: string; at: number; repeat: reminders.Repeat }) =>
    this.write(() => reminders.addReminder(this.ctx, r));
  removeReminder = (id: string) => this.write(() => reminders.removeReminder(this.ctx, id));
  noteReminders = (noteId: string) => reminders.noteReminders(this.ctx, noteId);
  activeReminders = () => reminders.activeReminders(this.ctx);
  pinToWidget = (noteId: string, pinned: boolean) =>
    this.write(() => widget.pinToWidget(this.ctx, noteId, pinned));
  isPinnedToWidget = (noteId: string) => widget.isPinnedToWidget(this.ctx, noteId);
  widgetNotes = () => widget.widgetNotes(this.ctx);
  // Per-device note preferences and templates (P11).
  notePrefs = (noteId: string) => prefs.notePrefs(this.ctx, noteId);
  setPinned = (noteId: string, pinned: boolean) =>
    this.write(() => prefs.setPinned(this.ctx, noteId, pinned));
  setLocked = (noteId: string, locked: boolean) =>
    this.write(() => prefs.setLocked(this.ctx, noteId, locked));
  markOpened = (noteId: string) => this.write(() => prefs.markOpened(this.ctx, noteId));
  recentNotes = (limit?: number) =>
    notes.getNoteRows(this.ctx, prefs.recentNoteIds(this.ctx, limit));
  lockedNoteIds = () => prefs.lockedNoteIds(this.ctx);
  listTemplates = () => templates.listTemplates(this.ctx);
  saveTemplate = (name: string, body: Uint8Array) =>
    this.write(() => templates.saveTemplate(this.ctx, name, body));
  deleteTemplate = (id: string) => this.write(() => templates.deleteTemplate(this.ctx, id));
  templateBody = (id: string) => templates.templateBody(this.ctx, id);
  // Personal items synced between one person's devices (P12).
  queuedItems = (limit: number) => items.queuedItems(this.ctx, limit);
  ackItem = (kind: items.ItemKind, id: string, rev: number) =>
    items.ackItem(this.ctx, kind, id, rev);
  applyRemoteItems = (list: items.RemoteItem[]) =>
    this.write(
      () => items.applyRemoteItems(this.ctx, list),
      (n) => n > 0,
    );
  itemCursor = () => items.itemCursor(this.ctx);
  setItemCursor = (cursor: number) => items.setItemCursor(this.ctx, cursor);
  // Tasks (P14).
  listTasks = () => this.reads.get("tasks", () => taskStore.listTasks(this.ctx), "rest");
  getTask = (id: string) => taskStore.getTask(this.ctx, id);
  subtasksOf = (parentId: string): Task[] =>
    this.reads.get("subtasks", () => taskStore.allSubtasks(this.ctx), "rest")[parentId] ?? [];
  taskForItem = (noteId: string, itemKey: string) =>
    taskStore.taskForItem(this.ctx, noteId, itemKey);
  tasksOfNote = (noteId: string) => taskStore.tasksOfNote(this.ctx, noteId);
  createTask = (input: TaskInput) => this.write(() => taskStore.createTask(this.ctx, input));
  updateTask = (id: string, patch: Parameters<typeof taskStore.updateTask>[2]) =>
    this.write(() => taskStore.updateTask(this.ctx, id, patch));
  setTaskDone = (id: string, done: boolean, today: string) =>
    this.write(() => taskStore.setTaskDone(this.ctx, id, done, today));
  deleteTask = (id: string) => this.write(() => taskStore.deleteTask(this.ctx, id));
  reorderTasks = (ids: string[]) => this.write(() => taskStore.reorderTasks(this.ctx, ids));
  restoreTask = (t: Task) => this.write(() => taskStore.restoreTask(this.ctx, t));

  // Places for reminders by location (this device only).
  listPlaces = () => placeStore.listPlaces(this.ctx);
  getPlace = (id: string) => placeStore.getPlace(this.ctx, id);
  addPlace = (input: Parameters<typeof placeStore.addPlace>[1]) =>
    this.write(() => placeStore.addPlace(this.ctx, input));
  updatePlace = (id: string, patch: Parameters<typeof placeStore.updatePlace>[2]) =>
    this.write(() => placeStore.updatePlace(this.ctx, id, patch));
  deletePlace = (id: string) => this.write(() => placeStore.deletePlace(this.ctx, id));
  setTaskPlace = (taskId: string, link: Parameters<typeof placeStore.setTaskPlace>[2]) =>
    this.write(() => placeStore.setTaskPlace(this.ctx, taskId, link));
  placeOfTask = (taskId: string) => placeStore.placeOfTask(this.ctx, taskId);
  placeLinks = () => placeStore.placeLinks(this.ctx);
  setPlaceInside = (id: string, inside: boolean) =>
    this.write(() => placeStore.setPlaceInside(this.ctx, id, inside));
  markPlaceFired = (taskId: string, at: number) => placeStore.markPlaceFired(this.ctx, taskId, at);

  // On-device text recognition of images, for search (P12).
  pendingOcr = (limit: number) => attachments.pendingOcr(this.ctx, limit);
  setOcrText = (noteId: string, id: string, text: string) =>
    this.write(() => attachments.setOcrText(this.ctx, noteId, id, text));
  storeDoc = (noteId: string, update: Uint8Array | null) =>
    this.write(() => sync.storeDoc(this.ctx, noteId, update));

  // Spaces
  /** The space the store shows and writes ("guest", or the signed-in account's user id). */
  get space(): string {
    return this.ctx.space;
  }

  /** Switches to another space; every list, search, tag, trash and tree read follows it. */
  useSpace(space: string): void {
    this.write(() => {
      this.ctx.space = space;
    });
  }

  spaceCounts = (space: string) => spaces.spaceCounts(this.ctx.db, space);
  adoptGuest = (space: string) =>
    this.write(
      () => spaces.adoptGuest(this.ctx.db, space),
      (moved) => moved > 0,
    );
  wipeSpace = (space: string) => this.write(() => spaces.wipeSpace(this.ctx.db, space));
  unsentCount = () => spaces.unsentCount(this.ctx.db, this.ctx.space);

  // Settings
  getSetting(key: SettingKey): string | null {
    const all = this.reads.get(
      "settings",
      () =>
        Object.fromEntries(
          this.ctx.db
            .all<{ key: string; value: string }>("SELECT key, value FROM settings")
            .map((r) => [r.key, r.value]),
        ),
      "rest",
    );
    return all[key] ?? null;
  }

  setSetting(key: SettingKey, value: string): void {
    this.write(() =>
      this.ctx.db.run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        key,
        value,
      ),
    );
  }
}
