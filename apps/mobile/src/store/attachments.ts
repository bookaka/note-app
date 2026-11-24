/**
 * Attachments of notes on this device (P6). The note's text refers to one as `att:<id>`; a row here
 * says where its bytes are on this device and whether the server has them:
 *  - pending: added here, waiting to be uploaded (offline adds stay here until a sync can send them);
 *  - uploaded: on the server and here;
 *  - remote: on the server, not downloaded here yet (seen in a note that came from elsewhere).
 * Files themselves are handled by the app (src/attachment-files.ts); rows are removed with their note.
 */
import type { StoreContext } from "./context";
import { indexNote } from "./search-index";

export type AttachmentKind = "image" | "file";
export type AttachmentState = "pending" | "uploaded" | "remote";

/** Limits (BR10), checked before anything is kept. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export interface LocalAttachment {
  id: string;
  noteId: string;
  kind: AttachmentKind;
  name: string;
  size: number;
  localUri: string | null;
  state: AttachmentState;
  createdAt: number;
}

interface Row {
  id: string;
  note_id: string;
  kind: AttachmentKind;
  name: string;
  size: number;
  local_uri: string | null;
  state: AttachmentState;
  created_at: number;
}

const toAttachment = (r: Row): LocalAttachment => ({
  id: r.id,
  noteId: r.note_id,
  kind: r.kind,
  name: r.name,
  size: r.size,
  localUri: r.local_uri,
  state: r.state,
  createdAt: r.created_at,
});

export class AttachmentTooLargeError extends Error {
  constructor(readonly kind: AttachmentKind) {
    super("attachment: too large");
    this.name = "AttachmentTooLargeError";
  }
}

/** Keeps a new attachment of a note of this space, to be uploaded (state pending). */
export function addAttachment(
  ctx: StoreContext,
  a: {
    id: string;
    noteId: string;
    kind: AttachmentKind;
    name: string;
    size: number;
    localUri: string;
  },
): LocalAttachment {
  if (a.size > (a.kind === "image" ? MAX_IMAGE_BYTES : MAX_FILE_BYTES) || a.size <= 0) {
    throw new AttachmentTooLargeError(a.kind);
  }
  ctx.db.run(
    `INSERT INTO attachments (id, note_id, space, kind, name, size, local_uri, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    a.id,
    a.noteId,
    ctx.space,
    a.kind,
    a.name.slice(0, 200),
    a.size,
    a.localUri,
    ctx.now(),
  );
  indexNote(ctx, a.noteId); // file names are searchable (P11)
  return getAttachment(ctx, a.noteId, a.id)!;
}

export function getAttachment(
  ctx: StoreContext,
  noteId: string,
  id: string,
): LocalAttachment | undefined {
  const r = ctx.db.get<Row>(
    "SELECT * FROM attachments WHERE note_id = ? AND id = ? AND space = ?",
    noteId,
    id,
    ctx.space,
  );
  return r ? toAttachment(r) : undefined;
}

/** Pending attachments whose note the server already has (version > 0), oldest first. */
export function pendingUploads(ctx: StoreContext, limit: number): LocalAttachment[] {
  return ctx.db
    .all<Row>(
      `SELECT a.* FROM attachments a JOIN notes n ON n.id = a.note_id
       WHERE a.space = ? AND a.state = 'pending' AND n.version > 0 AND n.deleted_at IS NULL
       ORDER BY a.created_at, a.id LIMIT ?`,
      ctx.space,
      limit,
    )
    .map(toAttachment);
}

export function markUploaded(ctx: StoreContext, noteId: string, id: string): void {
  ctx.db.run(
    "UPDATE attachments SET state = 'uploaded' WHERE note_id = ? AND id = ? AND space = ? AND state = 'pending'",
    noteId,
    id,
    ctx.space,
  );
}

/** The server refused an upload for good (too large, quota, note gone): forget it here. */
export function dropAttachment(ctx: StoreContext, noteId: string, id: string): void {
  ctx.db.run(
    "DELETE FROM attachments WHERE note_id = ? AND id = ? AND space = ?",
    noteId,
    id,
    ctx.space,
  );
  indexNote(ctx, noteId);
}

/** An attachment seen in a note from elsewhere: known, not downloaded yet. */
export function noteRemoteAttachment(
  ctx: StoreContext,
  a: { id: string; noteId: string; kind: AttachmentKind; name: string; size: number },
): void {
  ctx.db.run(
    `INSERT INTO attachments (id, note_id, space, kind, name, size, local_uri, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'remote', ?)
     ON CONFLICT (note_id, id) DO NOTHING`,
    a.id,
    a.noteId,
    ctx.space,
    a.kind,
    a.name.slice(0, 200),
    a.size,
    ctx.now(),
  );
  indexNote(ctx, a.noteId);
}

/** A downloaded attachment is now at localUri. */
export function markDownloaded(
  ctx: StoreContext,
  noteId: string,
  id: string,
  localUri: string,
): void {
  ctx.db.run(
    "UPDATE attachments SET local_uri = ?, state = 'uploaded' WHERE note_id = ? AND id = ? AND space = ?",
    localUri,
    noteId,
    id,
    ctx.space,
  );
}

/** Every local file a row still points at (the app deletes the others). */
export function referencedFiles(ctx: StoreContext): Set<string> {
  return new Set(
    ctx.db
      .all<{ local_uri: string }>("SELECT local_uri FROM attachments WHERE local_uri IS NOT NULL")
      .map((r) => r.local_uri),
  );
}

/** Most characters kept from one image's recognized text. */
export const MAX_OCR_CHARS = 5000;

/** Images of this space that are on the device and not read yet (P12 OCR), oldest first. */
export function pendingOcr(
  ctx: StoreContext,
  limit: number,
): { noteId: string; id: string; localUri: string }[] {
  return ctx.db
    .all<{ note_id: string; id: string; local_uri: string }>(
      `SELECT note_id, id, local_uri FROM attachments
       WHERE space = ? AND kind = 'image' AND local_uri IS NOT NULL AND ocr_done = 0
       ORDER BY created_at, id LIMIT ?`,
      ctx.space,
      limit,
    )
    .map((r) => ({ noteId: r.note_id, id: r.id, localUri: r.local_uri }));
}

/** Keeps an image's recognized text (empty when there was none or it could not be read). */
export function setOcrText(ctx: StoreContext, noteId: string, id: string, text: string): void {
  const clean = text.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, MAX_OCR_CHARS);
  ctx.db.tx(() => {
    ctx.db.run(
      "UPDATE attachments SET ocr_text = ?, ocr_done = 1 WHERE note_id = ? AND id = ? AND space = ?",
      clean || null,
      noteId,
      id,
      ctx.space,
    );
    indexNote(ctx, noteId);
  });
}
