/**
 * Attachment transfers (P6): uploading what was added on this device, and downloading what the
 * editor needs to show or open. The bytes move file to file through a Transfer (expo-file-system in
 * the app, a fake in tests), never through JavaScript memory; the access token goes in the
 * Authorization header like every API call, refreshed once on a 401.
 *
 * Upload outcomes: 200/201 → uploaded; 404/409/410/413 (the note is gone or deleted, other bytes,
 * the quota, too large) → the attachment cannot ever be sent: it is dropped here with a sync
 * warning; a network error or 5xx/429 → left pending for the next pass.
 */
import type { LocalStore } from "../store";
import type { AttachmentKind, LocalAttachment } from "../store/attachments";
import type { ApiClient } from "./api";

export interface Transfer {
  /** PUT the file's bytes to url. */
  upload(
    url: string,
    fileUri: string,
    headers: Record<string, string>,
  ): Promise<{ status: number; body: string }>;
  /** GET url into toUri (created or replaced). */
  download(
    url: string,
    toUri: string,
    headers: Record<string, string>,
  ): Promise<{ status: number }>;
}

export interface AttachmentSyncOptions {
  store: LocalStore;
  api: ApiClient;
  /** The access token to send (refreshed when about to expire); null when signed out. */
  accessToken: () => Promise<string | null>;
  /** Refreshes after a 401; true when a new token is ready. */
  refresh: () => Promise<boolean>;
  transfer: Transfer;
  /** Where downloaded attachments are kept (a directory URI ending with "/"). */
  cacheDir: string;
}

const path = (noteId: string, id: string) =>
  `/v1/notes/${encodeURIComponent(noteId)}/attachments/${encodeURIComponent(id)}`;

/** Thrown when a transfer could not reach the server (try again later). */
export class TransferFailedError extends Error {
  constructor() {
    super("attachments: transfer failed");
    this.name = "TransferFailedError";
  }
}

export class AttachmentSync {
  constructor(private readonly o: AttachmentSyncOptions) {}

  private async headers(): Promise<Record<string, string> | null> {
    const token = await this.o.accessToken();
    if (!token) return null;
    return { ...this.o.api.clientHeaders(), Authorization: `Bearer ${token}` };
  }

  private url(p: string): string {
    return this.o.api.baseUrl.replace(/\/+$/, "") + p;
  }

  /** Runs a transfer, refreshing the token once on a 401. Null when signed out. */
  private async withAuth<T extends { status: number }>(
    run: (headers: Record<string, string>) => Promise<T>,
  ): Promise<T | null> {
    let headers = await this.headers();
    if (!headers) return null;
    let res = await run(headers);
    if (res.status === 401 && (await this.o.refresh())) {
      headers = await this.headers();
      if (!headers) return null;
      res = await run(headers);
    }
    return res;
  }

  /** Uploads pending attachments whose note is on the server; returns how many went up. */
  async uploadPending(limit = 5): Promise<number> {
    let done = 0;
    for (const a of this.o.store.pendingUploads(limit)) {
      if (!a.localUri) continue;
      const url = `${this.url(path(a.noteId, a.id))}?name=${encodeURIComponent(a.name)}`;
      if (!this.o.api.allows(url)) return done;
      let res: { status: number; body: string } | null;
      try {
        res = await this.withAuth((h) => this.o.transfer.upload(url, a.localUri!, h));
      } catch {
        return done; // offline: the next pass tries again
      }
      if (!res) return done;
      if (res.status === 200 || res.status === 201) {
        this.o.store.markUploaded(a.noteId, a.id);
        done++;
      } else if ([404, 409, 410, 413].includes(res.status)) {
        this.o.store.dropAttachment(a.noteId, a.id);
        this.o.store.recordSyncWarning({ entity: "note", id: a.noteId, code: codeOf(res) });
      } else {
        return done; // the server or a limit: later
      }
    }
    return done;
  }

  /**
   * The local file of an attachment, downloading it first if this device does not have it yet.
   * Throws TransferFailedError when it cannot be had now.
   */
  async localFile(
    noteId: string,
    id: string,
    hint: { kind: AttachmentKind; name: string } = { kind: "image", name: "" },
  ): Promise<LocalAttachment> {
    const known = this.o.store.getAttachment(noteId, id);
    if (known?.localUri) return known;
    if (!known) this.o.store.noteRemoteAttachment({ noteId, id, ...hint, size: 1 });
    const to = `${this.o.cacheDir}${noteId}-${id}`;
    const url = this.url(path(noteId, id));
    if (!this.o.api.allows(url)) throw new TransferFailedError();
    let res: { status: number } | null;
    try {
      res = await this.withAuth((h) => this.o.transfer.download(url, to, h));
    } catch {
      throw new TransferFailedError();
    }
    if (!res || res.status !== 200) throw new TransferFailedError();
    this.o.store.markDownloaded(noteId, id, to);
    return this.o.store.getAttachment(noteId, id)!;
  }
}

function codeOf(res: { status: number; body: string }): string {
  try {
    const code = (JSON.parse(res.body) as { error?: { code?: unknown } }).error?.code;
    if (typeof code === "string" && code) return code;
  } catch {
    // not JSON
  }
  return res.status === 413 ? "payload_too_large" : `http_${res.status}`;
}
