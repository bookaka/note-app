/**
 * Push: tell the server what changed here. Metadata rows go first, oldest first, each marked as
 * sent once before it leaves (so a retry repeats it exactly, with the same idempotency key); then
 * the body rows of notes whose create reached the server. Bodies typed into a note before it was
 * deleted go just before the delete (otherwise the server would make a recovered copy).
 *
 * - Success: the row is deleted and the server's answer applied, in one transaction.
 * - A refusal a retry cannot fix (400, 404, 409, 410, 413, 422): the row is dropped, a sync warning
 *   recorded, and the entity re-read (410: removed here too).
 * - Network errors, 5xx and 429, a session that ended, an app that is too old: the pass stops; the
 *   row stays (marked as sent once) for the next pass.
 */
import { bytesToBase64 } from "@note/shared";
import type { LocalStore, OutboxRow, RemoteFolder, RemoteNote } from "../store";
import {
  ApiError,
  NetworkError,
  SessionEndedError,
  UpgradeRequiredError,
  type ApiClient,
} from "./api";
import { toRequest } from "./requests";

export type StopReason = "network" | "server" | "session" | "upgrade";

export interface PushResult {
  sent: number;
  dropped: number;
  stoppedBy?: StopReason;
}

/** Body rows sent per request batch (one request per row). */
const BODY_BATCH = 20;

/** Why a pass must stop for this error, or null when the error belongs to one row only. */
export function stopReason(error: unknown): StopReason | null {
  if (error instanceof NetworkError) return "network";
  if (error instanceof SessionEndedError) return "session";
  if (error instanceof UpgradeRequiredError) return "upgrade";
  if (error instanceof ApiError && (error.status >= 500 || error.status === 429)) return "server";
  if (error instanceof ApiError) return null;
  return "server"; // anything unexpected: stop and try again later
}

type Answer = { note?: RemoteNote; folder?: RemoteFolder } | undefined;

export interface PushOptions {
  /** The note open in the editor: its bodies go over the live socket. */
  openNoteId?: string;
}

export async function push(
  store: LocalStore,
  api: ApiClient,
  o: PushOptions = {},
): Promise<PushResult> {
  let sent = 0;
  let dropped = 0;
  store.mergeOutbox();
  for (let row = store.nextOutbox(); row; row = store.nextOutbox()) {
    if (row.entity === "note" && row.op === "delete") {
      const stop = await pushBodies(store, api, row.entityId);
      if (stop) return { sent, dropped, stoppedBy: stop };
    }
    if (row.entity === "note" && row.op === "purge") store.dropPendingBodies(row.entityId);
    const req = toRequest(row, { version: store.localVersion(row.entity, row.entityId) });
    if (!req) {
      store.dropOutbox(row.id);
      dropped++;
      continue;
    }
    if (row.attemptedAt === null) store.markAttempted(row.id);
    try {
      const answer = await api.request<Answer>(req.method, req.path, {
        body: req.body,
        idempotencyKey: req.idempotencyKey,
      });
      store.completeOutbox(row.id, answer?.note ?? answer?.folder ?? null);
      sent++;
    } catch (error) {
      const stop = stopReason(error);
      if (stop) return { sent, dropped, stoppedBy: stop };
      const e = error as ApiError;
      if (e.code === "folder_unavailable" && store.requeueAtTop(row.id)) {
        // Its folder is binned or gone elsewhere: it is created at the top level instead.
        store.recordSyncWarning({ entity: row.entity, id: row.entityId, code: e.code });
        continue;
      }
      refused(store, row, e);
      dropped++;
    }
  }
  const stop = await pushBodies(store, api, undefined, o.openNoteId);
  return stop ? { sent, dropped, stoppedBy: stop } : { sent, dropped };
}

function refused(store: LocalStore, row: OutboxRow, error: ApiError): void {
  store.dropOutbox(row.id);
  store.recordSyncWarning({ entity: row.entity, id: row.entityId, code: error.code });
  if (error.status === 410) store.removePurged(row.entity, row.entityId);
  else store.refetch(row.entity, row.entityId);
}

/** Sends pending body rows (of one note, or of every note); returns why it stopped, if it did. */
async function pushBodies(
  store: LocalStore,
  api: ApiClient,
  noteId?: string,
  exceptNoteId?: string,
): Promise<StopReason | null> {
  for (let batch = store.pendingBodies(BODY_BATCH, noteId, exceptNoteId); batch.length > 0;) {
    for (const body of batch) {
      try {
        await api.request("POST", `/v1/notes/${encodeURIComponent(body.noteId)}/updates`, {
          body: { update: bytesToBase64(body.data), ref: `b${body.id}` },
        });
      } catch (error) {
        const stop = stopReason(error);
        if (stop) return stop;
        // The server cannot take it (the note is deleted: it made a recovered copy, which the feed
        // brings with a notice; purged; or the update is refused): it will never be sent.
        const e = error as ApiError;
        if (e.code !== "note_deleted") {
          store.recordSyncWarning({ entity: "note", id: body.noteId, code: e.code });
        }
      }
      store.markBodiesSent([body.id]);
    }
    batch = store.pendingBodies(BODY_BATCH, noteId, exceptNoteId);
  }
  return null;
}
