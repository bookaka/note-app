/**
 * Note metadata: create, change, move, tag, list, delete, restore and purge. Each change writes its
 * outbox row in the same transaction. Lists show live notes only, newest change first.
 */
import { RESTORE_WINDOW_MS, type StoreContext } from "./context";
import { liveFolder } from "./folders";
import { recordOutbox } from "./outbox";
import { indexNote } from "./search-index";
import { cleanTags, cleanTitle, compareNames } from "./text";

export class NoteNotFoundError extends Error {
  constructor() {
    super("note not found");
    this.name = "NoteNotFoundError";
  }
}

export interface Note {
  id: string;
  folderId: string | null;
  title: string;
  tags: string[];
  version: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  purgeAfter: number | null;
  /** Someone else owns it and shared it with this account: text and title only (P4). */
  shared: boolean;
}

export type Place =
  { kind: "all" } | { kind: "folder"; id: string | null } | { kind: "tag"; tag: string };

/** The orders a list of notes can have; the person's choice is kept on the device. */
export const NOTE_SORTS = ["updated", "created", "title"] as const;
export type NoteSort = (typeof NOTE_SORTS)[number];

/** The stored choice, or the newest change first. */
export function noteSortOf(setting: string | null): NoteSort {
  return NOTE_SORTS.find((s) => s === setting) ?? "updated";
}

/**
 * The notes in the chosen order. Pinned notes keep their place on top. The key of a title is what the
 * list shows: the title, or else the first line of the text; notes with neither come last.
 */
export function sortNotes(notes: NoteRow[], sort: NoteSort): NoteRow[] {
  if (sort === "updated") return notes; // the order listNotes gives
  const name = (n: NoteRow) => n.title.trim() || (n.snippet.trim().split("\n")[0] ?? "");
  const byTitle = (a: NoteRow, b: NoteRow) => {
    const x = name(a);
    const y = name(b);
    if (x === "" || y === "") return Number(x === "") - Number(y === "");
    return compareNames(x, y);
  };
  const compare =
    sort === "title" ? byTitle : (a: NoteRow, b: NoteRow) => b.createdAt - a.createdAt;
  return [
    ...notes.filter((n) => n.pinned),
    ...notes.filter((n) => !n.pinned).sort((a, b) => compare(a, b) || (a.id < b.id ? -1 : 1)),
  ];
}

export interface NoteRow extends Note {
  /** The first 120 characters of the body text (empty for a locked note, P11). */
  snippet: string;
  /** Pinned to the top of lists on this device (P11). */
  pinned: boolean;
  /** Locked behind the phone's biometrics on this device (P11). */
  locked: boolean;
  /** How many live notes are nested under this one. */
  childCount: number;
}

interface NoteDbRow {
  id: string;
  folder_id: string | null;
  title: string;
  tags: string;
  version: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  purge_after: number | null;
  deleted_with: string | null;
  shared?: number;
  snippet?: string | null;
  pinned_at?: number | null;
  locked?: number | null;
  child_count?: number | null;
}

function toNote(r: NoteDbRow): Note {
  return {
    id: r.id,
    folderId: r.folder_id,
    title: r.title,
    tags: JSON.parse(r.tags) as string[],
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
    purgeAfter: r.purge_after,
    shared: r.shared === 1,
  };
}

function row(ctx: StoreContext, id: string): NoteDbRow | undefined {
  return ctx.db.get<NoteDbRow>("SELECT * FROM notes WHERE id = ? AND space = ?", id, ctx.space);
}

function liveRow(ctx: StoreContext, id: string): NoteDbRow {
  const n = row(ctx, id);
  if (!n || n.deleted_at !== null) throw new NoteNotFoundError();
  return n;
}

export function getNote(ctx: StoreContext, id: string): Note | undefined {
  const n = row(ctx, id);
  return n ? toNote(n) : undefined;
}

export function createNote(
  ctx: StoreContext,
  init: { folderId?: string | null; title?: string; tags?: string[] },
): Note {
  const title = cleanTitle(init.title ?? "");
  const tags = cleanTags(init.tags ?? []);
  const folderId = init.folderId ?? null;
  return ctx.db.tx(() => {
    if (folderId !== null) liveFolder(ctx, folderId);
    const id = ctx.newId();
    const t = ctx.now();
    ctx.db.run(
      `INSERT INTO notes (id, space, folder_id, title, tags, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      id,
      ctx.space,
      folderId,
      title,
      JSON.stringify(tags),
      t,
      t,
    );
    recordOutbox(ctx, "note", id, "create", { id, folderId, title, tags });
    indexNote(ctx, id);
    return toNote(row(ctx, id) as NoteDbRow);
  });
}

export function updateNote(
  ctx: StoreContext,
  id: string,
  patch: { title?: string; tags?: string[] },
): Note {
  const title = patch.title === undefined ? undefined : cleanTitle(patch.title);
  const tags = patch.tags === undefined ? undefined : cleanTags(patch.tags);
  return ctx.db.tx(() => {
    liveRow(ctx, id);
    ctx.db.run(
      `UPDATE notes SET title = coalesce(?, title), tags = coalesce(?, tags), updated_at = ? WHERE id = ?`,
      title ?? null,
      tags === undefined ? null : JSON.stringify(tags),
      ctx.now(),
      id,
    );
    recordOutbox(ctx, "note", id, "update", { title, tags });
    indexNote(ctx, id);
    return toNote(row(ctx, id) as NoteDbRow);
  });
}

export function moveNote(ctx: StoreContext, id: string, folderId: string | null): Note {
  return ctx.db.tx(() => {
    liveRow(ctx, id);
    if (folderId !== null) liveFolder(ctx, folderId);
    ctx.db.run(
      "UPDATE notes SET folder_id = ?, updated_at = ? WHERE id = ?",
      folderId,
      ctx.now(),
      id,
    );
    recordOutbox(ctx, "note", id, "move", { folderId });
    return toNote(row(ctx, id) as NoteDbRow);
  });
}

const LIST_SELECT = `SELECT n.*, substr(coalesce(t.text, ''), 1, 120) AS snippet,
  pin.pinned_at, p.locked,
  (SELECT count(*) FROM note_parents np JOIN notes c ON c.id = np.note_id AND c.deleted_at IS NULL
    WHERE np.parent_id = n.id AND np.space = n.space) AS child_count
  FROM notes n LEFT JOIN note_text t ON t.note_id = n.id LEFT JOIN note_prefs p ON p.note_id = n.id
  LEFT JOIN pins pin ON pin.note_id = n.id AND pin.space = n.space`;

function toRow(r: NoteDbRow): NoteRow {
  const locked = r.locked === 1;
  return {
    ...toNote(r),
    // a [[link]] reads as its title in the list, as it does in the note
    snippet: locked ? "" : (r.snippet ?? "").replace(/\[\[([^[\]\n]{1,200})\]\]/g, "$1"),
    pinned: r.pinned_at != null,
    locked,
    childCount: r.child_count ?? 0,
  };
}

// A sub-page lives inside its parent; it is a top-level note again when the parent is gone.
const TOP_LEVEL = ` AND NOT EXISTS (SELECT 1 FROM note_parents np JOIN notes pn
    ON pn.id = np.parent_id AND pn.deleted_at IS NULL WHERE np.note_id = n.id AND np.space = n.space)`;
// Pinned notes first (most recently pinned on top), then the newest change first.
const LIST_ORDER = " ORDER BY pin.pinned_at IS NULL, pin.pinned_at DESC, n.updated_at DESC, n.id";

/** The titles of the top-level notes, in the order of the list of all notes. */
export function noteTitles(ctx: StoreContext): { id: string; title: string }[] {
  return ctx.db.all<{ id: string; title: string }>(
    `SELECT n.id, n.title FROM notes n
     LEFT JOIN pins pin ON pin.note_id = n.id AND pin.space = n.space
     WHERE n.space = ? AND n.deleted_at IS NULL${TOP_LEVEL}${LIST_ORDER}`,
    ctx.space,
  );
}

export function listNotes(ctx: StoreContext, place: Place): NoteRow[] {
  const base = `${LIST_SELECT} WHERE n.space = ? AND n.deleted_at IS NULL`;
  const topLevel = TOP_LEVEL;
  const order = LIST_ORDER;
  let rows: NoteDbRow[];
  if (place.kind === "all") {
    rows = ctx.db.all<NoteDbRow>(base + topLevel + order, ctx.space);
  } else if (place.kind === "folder") {
    rows =
      place.id === null
        ? ctx.db.all<NoteDbRow>(`${base}${topLevel} AND n.folder_id IS NULL${order}`, ctx.space)
        : ctx.db.all<NoteDbRow>(
            `${base}${topLevel} AND n.folder_id = ?${order}`,
            ctx.space,
            place.id,
          );
  } else {
    const tag = place.tag.normalize("NFC").trim().toLowerCase();
    rows = ctx.db.all<NoteDbRow>(
      `${base} AND EXISTS (SELECT 1 FROM json_each(n.tags) WHERE value = ?)${order}`,
      ctx.space,
      tag,
    );
  }
  return rows.map(toRow);
}

/** The rows of these notes, in the given order (missing ids are skipped). */
export function getNoteRows(ctx: StoreContext, ids: string[]): NoteRow[] {
  if (ids.length === 0) return [];
  const rows = ctx.db.all<NoteDbRow>(
    `${LIST_SELECT} WHERE n.id IN (${ids.map(() => "?").join(", ")})`,
    ...ids,
  );
  const byId = new Map(rows.map((r) => [r.id, toRow(r)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export function listTags(ctx: StoreContext): { tag: string; count: number }[] {
  return ctx.db
    .all<{ tag: string; count: number }>(
      `SELECT j.value AS tag, count(*) AS count FROM notes n, json_each(n.tags) j
       WHERE n.space = ? AND n.deleted_at IS NULL GROUP BY j.value`,
      ctx.space,
    )
    .sort((a, b) => compareNames(a.tag, b.tag));
}

/** Notes trashed together with their parent share its moment, give or take the clocks of two devices and the time a long offline replay takes. */
const TOGETHER_MS = 60_000;

/** Every note below this one (to any depth), live or in the trash. */
function descendants(ctx: StoreContext, id: string): NoteDbRow[] {
  return ctx.db.all<NoteDbRow>(
    `WITH RECURSIVE d(id) AS (
       SELECT note_id FROM note_parents WHERE parent_id = ? AND space = ?
       UNION
       SELECT p.note_id FROM note_parents p JOIN d ON p.parent_id = d.id WHERE p.space = ?
     )
     SELECT n.* FROM notes n JOIN d ON d.id = n.id WHERE n.space = ?`,
    id,
    ctx.space,
    ctx.space,
    ctx.space,
  );
}

/** What was trashed with a binned note: its sub-pages that went at the same moment. */
function trashedWith(ctx: StoreContext, root: NoteDbRow): NoteDbRow[] {
  if (root.deleted_at === null) return [];
  const at = root.deleted_at;
  return descendants(ctx, root.id).filter(
    (n) => n.deleted_at !== null && Math.abs(n.deleted_at - at) <= TOGETHER_MS,
  );
}

/**
 * Moves a note to the trash for 30 days. Its sub-pages go with it (at the same moment, as notes of
 * their own), so none is left hanging under a note that is gone; restoring the note brings them back.
 */
export function deleteNote(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    const n = row(ctx, id);
    if (!n) throw new NoteNotFoundError();
    if (n.deleted_at !== null) return;
    const t = ctx.now();
    for (const target of [n, ...descendants(ctx, id).filter((c) => c.deleted_at === null)]) {
      ctx.db.run(
        `UPDATE notes SET deleted_at = ?, purge_after = ?, deleted_with = NULL, updated_at = ? WHERE id = ?`,
        t,
        t + RESTORE_WINDOW_MS,
        t,
        target.id,
      );
      recordOutbox(ctx, "note", target.id, "delete", {});
    }
  });
}

/** Brings one binned note back; to the top level when its folder is gone or binned. */
function restoreOne(ctx: StoreContext, n: NoteDbRow): boolean {
  let folderId = n.folder_id;
  let movedToTop = false;
  if (folderId !== null) {
    const f = ctx.db.get<{ deleted_at: number | null }>(
      "SELECT deleted_at FROM folders WHERE id = ?",
      folderId,
    );
    if (!f || f.deleted_at !== null) {
      folderId = null;
      movedToTop = true;
    }
  }
  ctx.db.run(
    `UPDATE notes SET deleted_at = NULL, purge_after = NULL, deleted_with = NULL, folder_id = ?, updated_at = ?
     WHERE id = ?`,
    folderId,
    ctx.now(),
    n.id,
  );
  recordOutbox(ctx, "note", n.id, "restore", movedToTop ? { folderId: null } : {});
  return movedToTop;
}

/** Brings a binned note back with the sub-pages that were binned with it. */
export function restoreNote(ctx: StoreContext, id: string): { note: Note; movedToTop: boolean } {
  return ctx.db.tx(() => {
    const n = row(ctx, id);
    if (!n) throw new NoteNotFoundError();
    if (n.deleted_at === null) return { note: toNote(n), movedToTop: false };
    const together = trashedWith(ctx, n);
    const movedToTop = restoreOne(ctx, n);
    for (const child of together) restoreOne(ctx, child);
    return { note: toNote(row(ctx, id) as NoteDbRow), movedToTop };
  });
}

/** Deletes the note for good (its body and text go with it). */
export function purgeNote(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    const n = row(ctx, id);
    if (!n) throw new NoteNotFoundError();
    for (const target of [n, ...trashedWith(ctx, n)]) {
      ctx.db.run("DELETE FROM search WHERE note_id = ?", target.id);
      ctx.db.run("DELETE FROM notes WHERE id = ?", target.id);
      recordOutbox(ctx, "note", target.id, "purge", {});
    }
  });
}

/**
 * Removes a note that has no title and no body text (a ＋ that was never used). A note that was never
 * synced also takes its outbox rows with it, so the server never hears of it. A note in the trash
 * stays there.
 */
export function discardIfEmpty(ctx: StoreContext, id: string): boolean {
  return ctx.db.tx(() => {
    const n = row(ctx, id);
    if (!n || n.deleted_at !== null || n.title.trim() !== "") return false;
    const text = ctx.db.get<{ text: string }>("SELECT text FROM note_text WHERE note_id = ?", id);
    if (text && text.text.trim() !== "") return false;
    ctx.db.run("DELETE FROM search WHERE note_id = ?", id);
    ctx.db.run("DELETE FROM notes WHERE id = ?", id);
    if (n.version === 0) {
      ctx.db.run("DELETE FROM outbox WHERE entity = 'note' AND entity_id = ?", id);
    } else {
      recordOutbox(ctx, "note", id, "purge", {});
    }
    return true;
  });
}

/** Every live note of this account (sub-pages too), oldest first: for a backup. */
export function listAllNotes(ctx: StoreContext): Note[] {
  return ctx.db
    .all<NoteDbRow>(
      "SELECT * FROM notes WHERE space = ? AND deleted_at IS NULL ORDER BY created_at, id",
      ctx.space,
    )
    .map(toNote);
}

/** The live notes nested directly under a note, newest change first. */
export function listChildNotes(ctx: StoreContext, parentId: string): NoteRow[] {
  return ctx.db
    .all<NoteDbRow>(
      `${LIST_SELECT} JOIN note_parents link ON link.note_id = n.id AND link.space = n.space
       WHERE n.space = ? AND n.deleted_at IS NULL AND link.parent_id = ?
       ORDER BY n.updated_at DESC, n.id`,
      ctx.space,
      parentId,
    )
    .map(toRow);
}
