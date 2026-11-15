/**
 * The live socket (/v1/live, see apps/api/api/live-protocol.md) for the note open in the editor:
 * its edits go as `update` frames (a body row is marked sent on `ack`; the ref is the row id), and
 * other devices' edits arrive as `sync` and relayed `update` frames. One socket for the app.
 *
 * - The first frame is `auth` with the access token; then every followed note is opened again
 *   (with its state vector) and every update not acknowledged yet is sent again, in order.
 * - Closed by the server for a limit (4006), a shutdown (1001) or a lost connection: reconnect
 *   after a random, growing wait (0.5 s doubling to 30 s); a good `sync` or `ack` resets it.
 *   4001 (token refused) also reconnects (the token is fetched again, refreshed if needed).
 * - 4002 (session ended) and 4426 (app too old) end it: no reconnect.
 */
import { base64ToBytes, bytesToBase64 } from "@note/shared";

/** The small part of the WebSocket API used here (React Native's WebSocket in the app). */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface Rejection {
  noteId: string;
  ref: string;
  reason: string;
  recoveredNoteId?: string;
}

export interface LiveClientOptions {
  url: string;
  createSocket: (url: string) => SocketLike;
  accessToken: () => Promise<string | null>;
  clientVersion: string;
  onUpdate: (noteId: string, update: Uint8Array) => void;
  onAck: (ref: string) => void;
  onRejected: (r: Rejection) => void;
  onSessionEnded: () => void;
  onUpgradeRequired: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  random?: () => number;
}

const OPEN = 1;
const RETRY_START_MS = 500;
const RETRY_MAX_MS = 30_000;

export class LiveClient {
  private readonly o: LiveClientOptions;
  private socket: SocketLike | null = null;
  private authed = false;
  private closed = false;
  private failures = 0;
  private retry: unknown = null;
  /** Followed notes and the state vector to open them with. */
  private readonly followed = new Map<string, Uint8Array | undefined>();
  /** Updates not acknowledged yet, by ref, in the order they were sent. */
  private readonly unacked = new Map<string, { noteId: string; data: Uint8Array }>();

  constructor(o: LiveClientOptions) {
    this.o = o;
  }

  /** Follows a note (connecting if needed). */
  follow(noteId: string, stateVector?: Uint8Array): void {
    this.closed = false;
    this.followed.set(noteId, stateVector);
    if (this.ready()) this.frame({ t: "open", note: noteId, ...svField(stateVector) });
    else this.connect();
  }

  unfollow(noteId: string): void {
    this.followed.delete(noteId);
    for (const [ref, u] of this.unacked) if (u.noteId === noteId) this.unacked.delete(ref);
    if (this.ready()) this.frame({ t: "close_note", note: noteId });
  }

  /** Sends an update of a followed note; true when it left now (otherwise it goes on reconnect). */
  send(noteId: string, update: Uint8Array, ref: string): boolean {
    if (!this.followed.has(noteId)) return false;
    this.unacked.set(ref, { noteId, data: update });
    if (!this.ready()) return false;
    this.frame({ t: "update", note: noteId, data: bytesToBase64(update), ref });
    return true;
  }

  /** Closes the socket for good (sign-out, no note open). */
  close(): void {
    this.closed = true;
    this.clearRetry();
    this.followed.clear();
    this.unacked.clear();
    const s = this.socket;
    this.socket = null;
    this.authed = false;
    s?.close();
  }

  private ready(): boolean {
    return this.authed && this.socket?.readyState === OPEN;
  }

  private frame(f: Record<string, unknown>): void {
    try {
      this.socket?.send(JSON.stringify(f));
    } catch {
      // A socket that is closing: the frame goes again after the reconnect.
    }
  }

  private connect(): void {
    if (this.socket || this.closed || this.retry !== null) return;
    const s = this.o.createSocket(this.o.url);
    this.socket = s;
    this.authed = false;
    s.onopen = () => void this.signIn(s);
    s.onmessage = (e) => this.receive(e.data);
    s.onerror = () => {};
    s.onclose = (e) => this.closedBy(s, e.code ?? 1006);
  }

  private async signIn(s: SocketLike): Promise<void> {
    const token = await this.o.accessToken().catch(() => null);
    if (s !== this.socket) return;
    if (!token) {
      s.close();
      return;
    }
    s.send(JSON.stringify({ t: "auth", token, client_version: this.o.clientVersion }));
    this.authed = true;
    for (const [noteId, sv] of this.followed)
      this.frame({ t: "open", note: noteId, ...svField(sv) });
    for (const [ref, u] of this.unacked) {
      this.frame({ t: "update", note: u.noteId, data: bytesToBase64(u.data), ref });
    }
  }

  private receive(data: unknown): void {
    let f: {
      t?: string;
      note?: string;
      data?: string;
      ref?: string;
      reason?: string;
      recovered_note_id?: string;
    };
    try {
      f = JSON.parse(String(data)) as typeof f;
    } catch {
      return;
    }
    switch (f.t) {
      case "sync":
      case "update":
        if (f.note && f.data && this.followed.has(f.note))
          this.o.onUpdate(f.note, base64ToBytes(f.data));
        if (f.t === "sync") this.failures = 0;
        break;
      case "ack":
        if (f.ref !== undefined) {
          this.unacked.delete(f.ref);
          this.failures = 0;
          this.o.onAck(f.ref);
        }
        break;
      case "rejected":
        if (f.ref !== undefined && f.note) {
          this.unacked.delete(f.ref);
          this.o.onRejected({
            noteId: f.note,
            ref: f.ref,
            reason: f.reason ?? "invalid",
            ...(f.recovered_note_id ? { recoveredNoteId: f.recovered_note_id } : {}),
          });
        }
        break;
      case "denied":
        if (f.note) this.followed.delete(f.note);
        break;
      default:
        break;
    }
  }

  private closedBy(s: SocketLike, code: number): void {
    if (s !== this.socket) return;
    this.socket = null;
    this.authed = false;
    if (this.closed) return;
    if (code === 4002) {
      this.closed = true;
      this.o.onSessionEnded();
      return;
    }
    if (code === 4426) {
      this.closed = true;
      this.o.onUpgradeRequired();
      return;
    }
    if (this.followed.size === 0) return; // nothing to follow: stay closed until asked
    this.failures++;
    const base = Math.min(RETRY_MAX_MS, RETRY_START_MS * 2 ** (this.failures - 1));
    const wait = Math.round(base * (0.5 + 0.5 * (this.o.random ?? Math.random)()));
    const setTimer = this.o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.retry = setTimer(() => {
      this.retry = null;
      this.connect();
    }, wait);
  }

  private clearRetry(): void {
    if (this.retry !== null)
      (this.o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.retry);
    this.retry = null;
  }
}

function svField(sv: Uint8Array | undefined): { sv?: string } {
  return sv && sv.length > 0 ? { sv: bytesToBase64(sv) } : {};
}

/** The live socket address for a server address (https becomes wss, http becomes ws). */
export function liveUrl(base: string): string {
  return `${base.replace(/\/+$/, "").replace(/^http/i, "ws")}/v1/live`;
}
