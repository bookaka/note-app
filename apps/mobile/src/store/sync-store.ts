/**
 * The store's side of sync: the outbox queue (next row, sent once, done, dropped), body rows to
 * send, sync warnings, and "re-read" (the entity's local version is forgotten and the next pull
 * starts from the beginning, so the server's current state is applied again). Each function is one
 * transaction.
 */
import type { StoreContext } from "./context";
import type { OutboxEntity, OutboxRow } from "./outbox";
import type { components } from "@note/shared";
import {
  applyRemoteFolder,
  applyRemoteNote,
  removePurged,
  removeShared,
  storeRemoteBody,
  type RemoteFolder,
  type RemoteNote,
} from "./remote";

export interface SyncWarning {
  id: number;
  entity: OutboxEntity;
  entityId: string;
  code: string;
  at: number;
}

/** How many warnings a space keeps. */
const MAX_WARNINGS = 50;

type DbOutbox = {
  id: number;
  entity: OutboxEntity;
  entity_id: string;
  op: OutboxRow["op"];
  payload: string;
  idempotency_key: string;
  created_at: number;
  attempted_at: number | null;
};

export function nextOutbox(ctx: StoreContext): OutboxRow | undefined {
  const r = ctx.db.get<DbOutbox>(
    "SELECT * FROM outbox WHERE space = ? ORDER BY id LIMIT 1",
    ctx.space,
  );
  if (!r) return undefined;
  return {
    id: r.id,
    entity: r.entity,
    entityId: r.entity_id,
    op: r.op,
    payload: JSON.parse(r.payload) as Record<string, unknown>,
    idempotencyKey: r.idempotency_key,
    createdAt: r.created_at,
    attemptedAt: r.attempted_at,
  };
}

/** Marks a row as sent once: from now on it is repeated exactly, never merged. */
export function markAttempted(ctx: StoreContext, id: number): void {
  ctx.db.run(
    "UPDATE outbox SET attempted_at = ? WHERE id = ? AND space = ?",
    ctx.now(),
    id,
    ctx.space,
  );
}

export function dropOutbox(ctx: StoreContext, id: number): void {
  ctx.db.run("DELETE FROM outbox WHERE id = ? AND space = ?", id, ctx.space);
}

function isNote(x: RemoteNote | RemoteFolder): x is RemoteNote {
  return "title" in x;
}

/**
 * The server accepted the row: delete it and take the server's answer, in one transaction. While
 * later rows of the same entity are still waiting, only the version is taken (their edits are
 * newer than the answer); otherwise every field is.
 */
export function completeOutbox(
  ctx: StoreContext,
  id: number,
  server: RemoteNote | RemoteFolder | null,
): void {
  ctx.db.tx(() => {
    const row = ctx.db.get<{ entity: OutboxEntity; entity_id: string }>(
      "SELECT entity, entity_id FROM outbox WHERE id = ? AND space = ?",
      id,
      ctx.space,
    );
    if (!row) return;
    ctx.db.run("DELETE FROM outbox WHERE id = ?", id);
    if (!server) return;
    const waiting = ctx.db.get<{ n: number }>(
      "SELECT count(*) AS n FROM outbox WHERE space = ? AND entity = ? AND entity_id = ?",
      ctx.space,
      row.entity,
      row.entity_id,
    )?.n;
    if (waiting) {
      const table = row.entity === "note" ? "notes" : "folders";
      ctx.db.run(
        `UPDATE ${table} SET version = max(version, ?) WHERE id = ? AND space = ?`,
        server.version,
        row.entity_id,
        ctx.space,
      );
      return;
    }
    if (isNote(server)) applyRemoteNote(ctx, server);
    else applyRemoteFolder(ctx, server);
  });
}

/** The local version of a note or folder (0 when unknown to the server). */
export function localVersion(ctx: StoreContext, entity: OutboxEntity, id: string): number {
  const table = entity === "note" ? "notes" : "folders";
  return (
    ctx.db.get<{ version: number }>(
      `SELECT version FROM ${table} WHERE id = ? AND space = ?`,
      id,
      ctx.space,
    )?.version ?? 0
  );
}

/** Forgets the entity's version and restarts the pull from the beginning, so the server's state
 * of it is applied again (there is no single-item read in the API). */
export function refetch(ctx: StoreContext, entity: OutboxEntity, id: string): void {
  ctx.db.tx(() => {
    const table = entity === "note" ? "notes" : "folders";
    ctx.db.run(`UPDATE ${table} SET version = 0 WHERE id = ? AND space = ?`, id, ctx.space);
    ctx.db.run(
      "INSERT INTO sync_state (space, cursor) VALUES (?, 0) ON CONFLICT (space) DO UPDATE SET cursor = 0",
      ctx.space,
    );
  });
}

export interface PendingBody {
  id: number;
  noteId: string;
  data: Uint8Array;
}

/** Body rows to send, oldest first: only of notes whose create has reached the server; of one note
 * (noteId), or of every note but one (exceptNoteId: the open note, whose socket sends them). */
export function pendingBodies(
  ctx: StoreContext,
  limit: number,
  noteId?: string,
  exceptNoteId?: string,
): PendingBody[] {
  return ctx.db
    .all<{ id: number; note_id: string; data: Uint8Array }>(
      `SELECT b.id, b.note_id, b.data FROM note_bodies b JOIN notes n ON n.id = b.note_id
       WHERE n.space = ? AND b.pending = 1 AND (? IS NULL OR b.note_id = ?) AND (? IS NULL OR b.note_id <> ?)
         AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.space = n.space AND o.entity = 'note'
                         AND o.entity_id = n.id AND o.op = 'create')
       ORDER BY b.id LIMIT ?`,
      ctx.space,
      noteId ?? null,
      noteId ?? null,
      exceptNoteId ?? null,
      exceptNoteId ?? null,
      limit,
    )
    .map((r) => ({ id: r.id, noteId: r.note_id, data: new Uint8Array(r.data) }));
}

export function markBodiesSent(ctx: StoreContext, ids: number[]): void {
  if (ids.length === 0) return;
  ctx.db.run(
    `UPDATE note_bodies SET pending = 0 WHERE id IN (${ids.map(() => "?").join(", ")})`,
    ...ids,
  );
}

/** Marks every pending body row of a note as sent (its content is gone: delete now). */
export function dropPendingBodies(ctx: StoreContext, noteId: string): void {
  ctx.db.run("UPDATE note_bodies SET pending = 0 WHERE note_id = ? AND pending = 1", noteId);
}

export function recordSyncWarning(
  ctx: StoreContext,
  w: { entity: OutboxEntity; id: string; code: string },
): void {
  ctx.db.tx(() => {
    ctx.db.run(
      "INSERT INTO sync_warnings (space, entity, entity_id, code, at) VALUES (?, ?, ?, ?, ?)",
      ctx.space,
      w.entity,
      w.id,
      w.code,
      ctx.now(),
    );
    ctx.db.run(
      `DELETE FROM sync_warnings WHERE space = ? AND id NOT IN
         (SELECT id FROM sync_warnings WHERE space = ? ORDER BY id DESC LIMIT ?)`,
      ctx.space,
      ctx.space,
      MAX_WARNINGS,
    );
  });
}

/** The space's warnings, newest first. */
export function syncWarnings(ctx: StoreContext): SyncWarning[] {
  return ctx.db
    .all<{ id: number; entity: OutboxEntity; entity_id: string; code: string; at: number }>(
      "SELECT id, entity, entity_id, code, at FROM sync_warnings WHERE space = ? ORDER BY id DESC",
      ctx.space,
    )
    .map((r) => ({ id: r.id, entity: r.entity, entityId: r.entity_id, code: r.code, at: r.at }));
}

export type FeedChange = components["schemas"]["Change"];

/** The space's saved feed cursor (0: never pulled). */
export function feedCursor(ctx: StoreContext): number {
  return (
    ctx.db.get<{ cursor: number }>("SELECT cursor FROM sync_state WHERE space = ?", ctx.space)
      ?.cursor ?? 0
  );
}

/**
 * Applies one page of the feed and saves the cursor after it, in one transaction, so a kill never
 * skips or repeats a row. A note upsert that was applied queues the note's doc (unless the note is
 * open: the live socket brings its body). Returns how many rows changed something.
 */
export function applyFeedPage(
  ctx: StoreContext,
  changes: FeedChange[],
  nextCursor: number,
  openNoteId?: string,
): number {
  return ctx.db.tx(() => {
    let applied = 0;
    for (const c of changes) {
      if (c.kind === "purged") {
        const id = c.entity === "note" ? c.note_id : c.folder_id;
        if (id) {
          removePurged(ctx, c.entity, id);
          applied++;
        }
      } else if (c.kind === "revoked") {
        if (c.note_id && removeShared(ctx, c.note_id)) applied++;
      } else if (c.kind === "upsert" || c.kind === "tombstone") {
        if (c.entity === "note" && c.note) {
          if (applyRemoteNote(ctx, c.note)) {
            applied++;
            if (c.kind === "upsert" && c.note.id !== openNoteId) {
              ctx.db.run(
                `INSERT INTO doc_queue (note_id, space, queued_at) VALUES (?, ?, ?)
                 ON CONFLICT (note_id) DO NOTHING`,
                c.note.id,
                ctx.space,
                ctx.now(),
              );
            }
          }
        } else if (c.entity === "folder" && c.folder && applyRemoteFolder(ctx, c.folder)) {
          applied++;
        }
      }
      // A row whose item has since changed state carries none (a later row says what it is now);
      // "notice" rows are read by the notices step.
    }
    ctx.db.run(
      `INSERT INTO sync_state (space, cursor, last_pull_at) VALUES (?, ?, ?)
       ON CONFLICT (space) DO UPDATE SET cursor = excluded.cursor, last_pull_at = excluded.last_pull_at`,
      ctx.space,
      nextCursor,
      ctx.now(),
    );
    return applied;
  });
}

/** Notes whose doc must still be fetched, oldest first. */
export function docQueue(ctx: StoreContext, limit: number): string[] {
  return ctx.db
    .all<{ note_id: string }>(
      "SELECT note_id FROM doc_queue WHERE space = ? ORDER BY queued_at, note_id LIMIT ?",
      ctx.space,
      limit,
    )
    .map((r) => r.note_id);
}

/** Stores a fetched doc and takes the note off the queue, in one transaction. */
export function storeDoc(ctx: StoreContext, noteId: string, update: Uint8Array | null): void {
  ctx.db.tx(() => {
    if (update) storeRemoteBody(ctx, noteId, update);
    ctx.db.run("DELETE FROM doc_queue WHERE note_id = ? AND space = ?", noteId, ctx.space);
  });
}

/**
 * A create the server refused because its folder is binned or gone elsewhere: the item goes to the
 * top level here, and the create is queued again without the folder (a new key: it is a new
 * request). True when the row was such a create.
 */
export function requeueAtTop(ctx: StoreContext, id: number): boolean {
  return ctx.db.tx(() => {
    const row = ctx.db.get<{
      entity: OutboxEntity;
      entity_id: string;
      op: string;
      payload: string;
    }>(
      "SELECT entity, entity_id, op, payload FROM outbox WHERE id = ? AND space = ?",
      id,
      ctx.space,
    );
    if (!row || row.op !== "create") return false;
    const field = row.entity === "note" ? "folderId" : "parentId";
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    if (typeof payload[field] !== "string") return false;
    payload[field] = null;
    ctx.db.run(
      "UPDATE outbox SET payload = ?, idempotency_key = ?, attempted_at = NULL WHERE id = ?",
      JSON.stringify(payload),
      `create-${ctx.newId()}`,
      id,
    );
    const table = row.entity === "note" ? "notes" : "folders";
    const column = row.entity === "note" ? "folder_id" : "parent_id";
    ctx.db.run(
      `UPDATE ${table} SET ${column} = NULL WHERE id = ? AND space = ?`,
      row.entity_id,
      ctx.space,
    );
    return true;
  });
}
