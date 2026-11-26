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
 * - P5: `presence` frames tell who has a note open. The app suspends the socket when it goes to the
 *   background (the OS would freeze it anyway) and resumes it at once when it comes back, opening
 *   every followed note again with its current state vector. While connected a `ping` goes every
 *   25 s; no frame within 10 s after it means the connection died silently (a suspended phone, a
 *   changed network) and the socket is replaced.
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

/** Someone with a note open (presence). */
export interface PresentUser {
  userId: string;
  email: string;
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
  /** Who has the note open now (this account included). */
  onPresence?: (noteId: string, users: PresentUser[]) => void;
  /** Another device's cursor in a followed note (P11); cursor "" means it is gone. */
  onCursor?: (
    noteId: string,
    c: { from: string; userId: string; email: string; cursor: string },
  ) => void;
  /**
   * The server does not know the note (yet): a note made a moment ago has not reached it. The note
   * stays followed and is opened again every few seconds; until then its edits cannot go over the
   * socket, so the caller lets the ordinary sync send them (onOpened says when the socket takes over).
   */
  onOpenDenied?: (noteId: string) => void;
  /** A note that was denied is open now. */
  onOpened?: (noteId: string) => void;
  /** The note's current state vector, for opening it again after a reconnect. */
  stateVectorOf?: (noteId: string) => Uint8Array | undefined;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  random?: () => number;
}

const OPEN = 1;
/** A note the server does not know yet is opened again this often, this many times. */
const DENIED_RETRY_MS = 3000;
const DENIED_RETRIES = 10;
const RETRY_START_MS = 500;
const RETRY_MAX_MS = 30_000;
/** A ping this often while connected... */
export const PING_EVERY_MS = 25_000;
/** ...and the connection counts as dead when nothing arrives this long after it. */
export const PONG_WITHIN_MS = 10_000;

export class LiveClient {
  private readonly o: LiveClientOptions;
  private socket: SocketLike | null = null;
  private authed = false;
  private closed = false;
  private failures = 0;
  private retry: unknown = null;
  private suspended = false;
  private pingTimer: unknown = null;
  private deadTimer: unknown = null;
  /** Followed notes and the state vector to open them with. */
  private readonly followed = new Map<string, Uint8Array | undefined>();
  /** Updates not acknowledged yet, by ref, in the order they were sent. */
  /** Followed notes the server refused to open, with how many times it was tried again. */
  private readonly denied = new Map<string, number>();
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
    this.denied.delete(noteId);
    for (const [ref, u] of this.unacked) if (u.noteId === noteId) this.unacked.delete(ref);
    if (this.ready()) this.frame({ t: "close_note", note: noteId });
  }

  /** Sends an update of a followed note; true when it left now (otherwise it goes on reconnect). */
  send(noteId: string, update: Uint8Array, ref: string): boolean {
    if (!this.followed.has(noteId) || this.denied.has(noteId)) return false;
    this.unacked.set(ref, { noteId, data: update });
    if (!this.ready()) return false;
    this.frame({ t: "update", note: noteId, data: bytesToBase64(update), ref });
    return true;
  }

  /** Shares this device's cursor in a followed note (P11); dropped when not connected. */
  sendCursor(noteId: string, cursor: string | null): void {
    if (!this.followed.has(noteId) || !this.ready()) return;
    const data = cursor ? bytesToBase64(new TextEncoder().encode(cursor)) : "";
    this.frame({ t: "cursor", note: noteId, data });
  }

  /**
   * The app went to the background: drop the socket now, keep what is followed and not yet
   * acknowledged, and do not reconnect until resume().
   */
  suspend(): void {
    this.suspended = true;
    this.clearRetry();
    this.stopHeartbeat();
    const s = this.socket;
    this.socket = null;
    this.authed = false;
    s?.close();
  }

  /** The app is back: reconnect at once (no back-off wait) if a note is followed. */
  resume(): void {
    this.suspended = false;
    this.failures = 0;
    this.clearRetry();
    if (this.followed.size > 0 && !this.closed) this.connect();
  }

  /** Closes the socket for good (sign-out, no note open). */
  close(): void {
    this.closed = true;
    this.clearRetry();
    this.stopHeartbeat();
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
    if (this.socket || this.closed || this.suspended || this.retry !== null) return;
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
    this.startHeartbeat(s);
    for (const [noteId, sv] of this.followed)
      this.frame({ t: "open", note: noteId, ...svField(this.o.stateVectorOf?.(noteId) ?? sv) });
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
      users?: { user_id?: unknown; email?: unknown }[];
      from?: string;
      user_id?: string;
      email?: string;
    };
    try {
      f = JSON.parse(String(data)) as typeof f;
    } catch {
      return;
    }
    this.alive(); // any frame proves the connection works
    switch (f.t) {
      case "presence":
        if (f.note && Array.isArray(f.users) && this.followed.has(f.note)) {
          this.o.onPresence?.(
            f.note,
            f.users
              .filter((u) => typeof u.user_id === "string")
              .map((u) => ({
                userId: u.user_id as string,
                email: typeof u.email === "string" ? u.email : "",
              })),
          );
        }
        break;
      case "cursor":
        if (f.note && typeof f.from === "string" && this.followed.has(f.note)) {
          let cursor: string;
          try {
            cursor = f.data ? new TextDecoder().decode(base64ToBytes(f.data)) : "";
          } catch {
            break;
          }
          this.o.onCursor?.(f.note, {
            from: f.from,
            userId: typeof f.user_id === "string" ? f.user_id : "",
            email: typeof f.email === "string" ? f.email : "",
            cursor,
          });
        }
        break;
      case "sync":
      case "update":
        if (f.note && f.data && this.followed.has(f.note))
          this.o.onUpdate(f.note, base64ToBytes(f.data));
        if (f.t === "sync") {
          this.failures = 0;
          if (f.note && this.denied.delete(f.note)) this.o.onOpened?.(f.note);
        }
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
        if (f.note) {
          this.o.onPresence?.(f.note, []);
          if (!this.followed.has(f.note)) break;
          const tries = this.denied.get(f.note) ?? 0;
          if (tries === 0) this.o.onOpenDenied?.(f.note);
          if (tries >= DENIED_RETRIES) {
            // it is not coming (a note this account may not read): stop following it
            this.followed.delete(f.note);
            this.denied.delete(f.note);
          } else {
            this.denied.set(f.note, tries + 1);
            const note = f.note;
            this.timer(() => {
              if (this.followed.has(note) && this.denied.has(note) && this.ready()) {
                this.frame({
                  t: "open",
                  note,
                  ...svField(this.o.stateVectorOf?.(note) ?? this.followed.get(note)),
                });
              }
            }, DENIED_RETRY_MS);
          }
        }
        break;
      default:
        break;
    }
  }

  private closedBy(s: SocketLike, code: number): void {
    if (s !== this.socket) return;
    this.socket = null;
    this.authed = false;
    this.stopHeartbeat();
    // Nobody is known to be here until the next presence frame.
    for (const noteId of this.followed.keys()) this.o.onPresence?.(noteId, []);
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

  private timer(fn: () => void, ms: number): unknown {
    return (this.o.setTimer ?? ((f, m) => setTimeout(f, m)))(fn, ms);
  }

  private clear(handle: unknown): void {
    if (handle !== null)
      (this.o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(handle);
  }

  private startHeartbeat(s: SocketLike): void {
    this.stopHeartbeat();
    const beat = () => {
      if (s !== this.socket) return;
      this.frame({ t: "ping" });
      this.clear(this.deadTimer);
      this.deadTimer = this.timer(() => {
        this.deadTimer = null;
        if (s !== this.socket) return;
        // Nothing came back: the connection is dead without a close event. Replace it.
        s.close();
        this.closedBy(s, 1006);
      }, PONG_WITHIN_MS);
      this.pingTimer = this.timer(beat, PING_EVERY_MS);
    };
    this.pingTimer = this.timer(beat, PING_EVERY_MS);
  }

  private alive(): void {
    this.clear(this.deadTimer);
    this.deadTimer = null;
  }

  private stopHeartbeat(): void {
    this.clear(this.pingTimer);
    this.clear(this.deadTimer);
    this.pingTimer = null;
    this.deadTimer = null;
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
