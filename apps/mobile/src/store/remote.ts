/**
 * Applying what the server says (the change feed, answers to our own writes, fetched bodies) to
 * the local store. Rules:
 * - A note or folder with a row still in the outbox is skipped: the local change has not reached
 *   the server, and the server's answer to it will bring the merged state.
 * - A version that is not newer than the local one is skipped (the feed may repeat rows).
 * - Server times are UTC strings; they are stored as UTC milliseconds (parseServerTime).
 * - A tombstone keeps deleted_with, so a branch binned on another device is one trash item.
 * - A note or folder whose folder has not arrived yet keeps that folder in remote_parents and shows
 *   at the top level until the folder arrives.
 * - Nothing here writes an outbox row: the server already knows.
 */
import * as Y from "yjs";
import type { components } from "@note/shared";
import { plainText } from "../note-text";
import { parseServerTime } from "../sync/api";
import type { StoreContext } from "./context";
import { indexNote } from "./search-index";

export type RemoteNote = components["schemas"]["Note"];
export type RemoteFolder = components["schemas"]["Folder"];
type Entity = "note" | "folder";

const time = (s: string | null | undefined) => (s == null ? null : parseServerTime(s));

function hasOutbox(ctx: StoreContext, entity: Entity, id: string): boolean {
  return (
    ctx.db.get<{ n: number }>(
      "SELECT count(*) AS n FROM outbox WHERE space = ? AND entity = ? AND entity_id = ?",
      ctx.space,
      entity,
      id,
    )?.n !== 0
  );
}

/** Whether the remote row should be applied: not ours to hold back, and newer than ours. */
function shouldApply(ctx: StoreContext, entity: Entity, id: string, version: number): boolean {
  const table = entity === "note" ? "notes" : "folders";
  const local = ctx.db.get<{ space: string; version: number }>(
    `SELECT space, version FROM ${table} WHERE id = ?`,
    id,
  );
  if (local && local.space !== ctx.space) return false; // an id of another space: never taken over
  if (local && version <= local.version) return false;
  return !hasOutbox(ctx, entity, id);
}

/** The local folder to point at: the parent if it is known here, else null (and remember it). */
function placeUnder(
  ctx: StoreContext,
  entity: Entity,
  id: string,
  parent: string | null,
): string | null {
  ctx.db.run("DELETE FROM remote_parents WHERE entity = ? AND id = ?", entity, id);
  if (parent === null) return null;
  const known = ctx.db.get(
    "SELECT 1 AS x FROM folders WHERE id = ? AND space = ?",
    parent,
    ctx.space,
  );
  if (known) return parent;
  ctx.db.run(
    "INSERT INTO remote_parents (entity, id, space, parent_id) VALUES (?, ?, ?, ?)",
    entity,
    id,
    ctx.space,
    parent,
  );
  return null;
}

/** Applies the note when the rules allow; true when it did. */
export function applyRemoteNote(ctx: StoreContext, n: RemoteNote): boolean {
  return ctx.db.tx(() => {
    const shared = n.access === "shared";
    // A shared note the owner deleted leaves this device: it never goes to a recipient's trash
    // (the owner may restore it, and then it comes back through the feed).
    if (shared && n.deleted_at) {
      removeNoteHere(ctx, n.id);
      return true;
    }
    if (!shouldApply(ctx, "note", n.id, n.version)) return false;
    const folderId = shared ? null : placeUnder(ctx, "note", n.id, n.folder_id);
    ctx.db.run(
      `INSERT INTO notes (id, space, folder_id, title, tags, version, created_at, updated_at,
                          deleted_at, purge_after, deleted_with, shared)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET folder_id = excluded.folder_id, title = excluded.title,
         tags = excluded.tags, version = excluded.version, created_at = excluded.created_at,
         updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
         purge_after = excluded.purge_after, deleted_with = excluded.deleted_with,
         shared = excluded.shared`,
      n.id,
      ctx.space,
      folderId,
      n.title,
      JSON.stringify(n.tags),
      n.version,
      parseServerTime(n.created_at),
      parseServerTime(n.updated_at),
      time(n.deleted_at),
      time(n.purge_after),
      n.deleted_with ?? null,
      shared ? 1 : 0,
    );
    indexNote(ctx, n.id);
    return true;
  });
}

/** Applies the folder when the rules allow; true when it did. */
export function applyRemoteFolder(ctx: StoreContext, f: RemoteFolder): boolean {
  return ctx.db.tx(() => {
    if (!shouldApply(ctx, "folder", f.id, f.version)) return false;
    const parentId = placeUnder(ctx, "folder", f.id, f.parent_id);
    ctx.db.run(
      `INSERT INTO folders (id, space, parent_id, name, version, created_at, updated_at,
                            deleted_at, purge_after, deleted_with)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name,
         version = excluded.version, created_at = excluded.created_at,
         updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
         purge_after = excluded.purge_after, deleted_with = excluded.deleted_with`,
      f.id,
      ctx.space,
      parentId,
      f.name,
      f.version,
      parseServerTime(f.created_at),
      parseServerTime(f.updated_at),
      time(f.deleted_at),
      time(f.purge_after),
      f.deleted_with ?? null,
    );
    // Rows that waited for this folder go into it now.
    const waiting = ctx.db.all<{ entity: Entity; id: string }>(
      "SELECT entity, id FROM remote_parents WHERE parent_id = ? AND space = ?",
      f.id,
      ctx.space,
    );
    for (const w of waiting) {
      if (w.entity === "note")
        ctx.db.run("UPDATE notes SET folder_id = ? WHERE id = ?", f.id, w.id);
      else if (w.id !== f.id)
        ctx.db.run("UPDATE folders SET parent_id = ? WHERE id = ?", f.id, w.id);
    }
    ctx.db.run("DELETE FROM remote_parents WHERE parent_id = ? AND space = ?", f.id, ctx.space);
    return true;
  });
}

/**
 * This account lost access to a shared note (revoked, left, or the team it came through ended):
 * the copy, its body, search row and queued edits leave this device, and a warning says so
 * (BR6). Notes this account owns are never touched by this.
 */
export function removeShared(ctx: StoreContext, id: string, warn = true): boolean {
  return ctx.db.tx(() => {
    const local = ctx.db.get<{ space: string; shared: number }>(
      "SELECT space, shared FROM notes WHERE id = ?",
      id,
    );
    if (!local || local.space !== ctx.space || local.shared !== 1) return false;
    removeNoteHere(ctx, id);
    if (!warn) return true; // the user left it on purpose
    ctx.db.run(
      "INSERT INTO sync_warnings (space, entity, entity_id, code, at) VALUES (?, 'note', ?, 'share_ended', ?)",
      ctx.space,
      id,
      ctx.now(),
    );
    return true;
  });
}

/** Removes a note of this space from the device: row, body, text, search row and queued edits. */
function removeNoteHere(ctx: StoreContext, id: string): void {
  const local = ctx.db.get<{ space: string }>("SELECT space FROM notes WHERE id = ?", id);
  if (local && local.space !== ctx.space) return;
  ctx.db.run(
    "DELETE FROM outbox WHERE space = ? AND entity = 'note' AND entity_id = ?",
    ctx.space,
    id,
  );
  ctx.db.run("DELETE FROM remote_parents WHERE entity = 'note' AND id = ?", id);
  ctx.db.run("DELETE FROM search WHERE note_id = ?", id);
  ctx.db.run("DELETE FROM doc_queue WHERE note_id = ?", id);
  ctx.db.run("DELETE FROM attachments WHERE note_id = ?", id);
  ctx.db.run("DELETE FROM notes WHERE id = ?", id); // bodies and text go with it
}

/** The server purged it: remove it here too (with its body, text, search row and queued rows). */
export function removePurged(ctx: StoreContext, entity: Entity, id: string): void {
  ctx.db.tx(() => {
    const table = entity === "note" ? "notes" : "folders";
    const local = ctx.db.get<{ space: string }>(`SELECT space FROM ${table} WHERE id = ?`, id);
    if (local && local.space !== ctx.space) return;
    // Its outbox rows could only be refused now (410).
    ctx.db.run(
      "DELETE FROM outbox WHERE space = ? AND entity = ? AND entity_id = ?",
      ctx.space,
      entity,
      id,
    );
    ctx.db.run("DELETE FROM remote_parents WHERE entity = ? AND id = ?", entity, id);
    if (entity === "note") {
      ctx.db.run("DELETE FROM search WHERE note_id = ?", id);
      ctx.db.run("DELETE FROM doc_queue WHERE note_id = ?", id);
      ctx.db.run("DELETE FROM attachments WHERE note_id = ?", id);
      ctx.db.run("DELETE FROM notes WHERE id = ?", id); // bodies and text go with it
      return;
    }
    // Rows still in it move to the top level (the server sends their own change rows too).
    ctx.db.run("UPDATE notes SET folder_id = NULL WHERE folder_id = ?", id);
    ctx.db.run("UPDATE folders SET parent_id = NULL WHERE parent_id = ?", id);
    ctx.db.run("DELETE FROM remote_parents WHERE parent_id = ?", id);
    ctx.db.run("DELETE FROM folders WHERE id = ?", id);
  });
}

/** Stores a body update from the server (pending 0) and refreshes the note's text and search row;
 * false when it brought nothing new. Yjs merges it with any local edit, sent or not. */
export function storeRemoteBody(ctx: StoreContext, noteId: string, update: Uint8Array): boolean {
  return ctx.db.tx(() => {
    const note = ctx.db.get(
      "SELECT 1 AS x FROM notes WHERE id = ? AND space = ?",
      noteId,
      ctx.space,
    );
    if (!note) return false;
    const doc = new Y.Doc();
    for (const r of ctx.db.all<{ data: Uint8Array }>(
      "SELECT data FROM note_bodies WHERE note_id = ? ORDER BY id",
      noteId,
    )) {
      Y.applyUpdate(doc, new Uint8Array(r.data));
    }
    // Only what this device does not have yet is stored (a repeated fetch adds no row).
    // (The whole state is compared: a deletion does not change the state vector.)
    const before = Y.encodeStateVector(doc);
    const beforeState = Y.encodeStateAsUpdate(doc);
    Y.applyUpdate(doc, update);
    if (equalBytes(beforeState, Y.encodeStateAsUpdate(doc))) {
      doc.destroy();
      return false;
    }
    const fresh = Y.diffUpdate(update, before);
    ctx.db.run("INSERT INTO note_bodies (note_id, data, pending) VALUES (?, ?, 0)", noteId, fresh);
    ctx.db.run(
      "INSERT INTO note_text (note_id, text) VALUES (?, ?) ON CONFLICT (note_id) DO UPDATE SET text = excluded.text",
      noteId,
      plainText(doc),
    );
    doc.destroy();
    indexNote(ctx, noteId);
    return true;
  });
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
