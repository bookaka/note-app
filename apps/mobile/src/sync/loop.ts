/**
 * The sync loop: one pass at a time (push, then pull, then the after-pass step: notices), while
 * signed in and in the foreground. Timing: a pass at start, then every 3 s; 1 s after a local
 * change; after a network or server error the wait grows from 1 s, doubling, to 60 s (with
 * jitter) and resets on a good pass. An app the server finds too old stops syncing until it is
 * restarted; a session that ended stops until the user signs in again. Local writes always work.
 *
 * A pass belongs to the space it started in. Every store call it makes checks that the store
 * still shows that space, so an answer that arrives after a sign-out writes nothing.
 */
import type { LocalStore } from "../store";
import {
  ApiError,
  NetworkError,
  SessionEndedError,
  UpgradeRequiredError,
  type ApiClient,
} from "./api";
import { pull, type PullResult } from "./pull";
import { push, type StopReason } from "./push";
import type { SessionManager } from "./session";

export type SyncStatusKind =
  "synced" | "syncing" | "offline" | "signed_out" | "session_ended" | "update_needed";

export interface SyncStatus {
  kind: SyncStatusKind;
  /** Changes not sent yet (outbox rows and body rows). */
  waiting: number;
}

export interface SyncLoopOptions {
  store: LocalStore;
  api: ApiClient;
  session: SessionManager;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** 0..1, for the backoff jitter (tests pass a fixed one). */
  random?: () => number;
  /** Runs at the end of every good pass (the notices step), on the pass's guarded store. */
  afterPass?: (store: LocalStore, api: ApiClient, pulled: PullResult) => Promise<void>;
}

const EVERY_MS = 3_000;
const AFTER_CHANGE_MS = 1_000;
const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

/** Thrown inside a pass when the store has moved to another space (sign-out, another account). */
class PassCancelled extends Error {
  constructor() {
    super("sync: the space changed during the pass");
    this.name = "PassCancelled";
  }
}

/** The store, but every call first checks that it still shows `space`. */
function guarded(store: LocalStore, space: string): LocalStore {
  return new Proxy(store, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (target.space !== space) throw new PassCancelled();
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

class Stopped extends Error {
  constructor(readonly reason: StopReason) {
    super(`sync: stopped (${reason})`);
  }
}

export class SyncLoop {
  status: SyncStatus = { kind: "signed_out", waiting: 0 };
  /** The note open in the editor (its body comes over the live socket). */
  openNoteId: string | undefined;

  private readonly o: SyncLoopOptions;
  private readonly random: () => number;
  private readonly listeners = new Set<() => void>();
  private timer: unknown = null;
  private timerAt = Infinity;
  private running: Promise<void> | null = null;
  private inPass = false; // set before the pass's first store call
  private again = false;
  private active = false;
  private failures = 0;
  private dead = false; // the app is too old: no passes until restart
  private unsubscribe: (() => void)[] = [];

  constructor(o: SyncLoopOptions) {
    this.o = o;
    this.random = o.random ?? Math.random;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(kind: SyncStatusKind): void {
    const next = { kind, waiting: this.o.store.unsentCount() };
    if (next.kind === this.status.kind && next.waiting === this.status.waiting) return;
    this.status = next;
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch (error) {
        console.warn(`sync: a listener failed: ${error instanceof Error ? error.name : ""}`);
      }
    }
  }

  private idleKind(): SyncStatusKind {
    if (this.dead) return "update_needed";
    const s = this.o.session.state;
    if (s === "signed_out") return "signed_out";
    if (s === "ended") return "session_ended";
    return this.failures > 0 ? "offline" : "synced";
  }

  /** Starts syncing (app in the foreground, or signed in): a pass now, then on the timers. */
  start(): void {
    if (this.active) return;
    this.active = true;
    this.unsubscribe = [
      this.o.store.subscribe(() => {
        // A local change: sync it soon. (A pass's own writes happen while it runs.)
        if (!this.inPass) this.poke();
        else {
          // The pass's own writes, or the user typing meanwhile: if something waits, go again.
          if (this.o.store.unsentCount() > 0) this.again = true;
          this.set(this.status.kind);
        }
      }),
      this.o.session.subscribe(() => {
        if (this.o.session.state === "signed_in") this.schedule(0);
        else {
          this.clear();
          this.set(this.idleKind());
        }
      }),
    ];
    this.set(this.idleKind());
    this.schedule(0);
  }

  /** Stops the timers (app in the background); a pass already running finishes. */
  stop(): void {
    this.active = false;
    this.clear();
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
  }

  /** Something changed here: a pass in 1 s (sooner if one was already due). */
  poke(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.set(this.status.kind);
    if (this.failures === 0) this.schedule(AFTER_CHANGE_MS);
  }

  /** Runs a pass now and resolves when it is over ("Sync first"). */
  async runNow(): Promise<void> {
    if (this.running) await this.running;
    await this.pass();
  }

  private clear(): void {
    if (this.timer !== null) this.o.clearTimer(this.timer);
    this.timer = null;
    this.timerAt = Infinity;
  }

  private schedule(ms: number): void {
    if (!this.active || this.dead) return;
    const at = this.o.now() + ms;
    if (this.timer !== null && this.timerAt <= at) return; // an earlier pass is already due
    this.clear();
    this.timerAt = at;
    this.timer = this.o.setTimer(() => {
      this.timer = null;
      this.timerAt = Infinity;
      void this.pass();
    }, ms);
  }

  private pass(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    if (this.dead || this.o.session.state !== "signed_in") {
      this.set(this.idleKind());
      return Promise.resolve();
    }
    this.running = this.runPass().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.poke();
      }
    });
    return this.running;
  }

  private async runPass(): Promise<void> {
    const store = guarded(this.o.store, this.o.store.space);
    this.inPass = true;
    this.set("syncing");
    try {
      const pushed = await push(store, this.o.api, { openNoteId: this.openNoteId });
      if (pushed.stoppedBy) throw new Stopped(pushed.stoppedBy);
      const pulled = await pull(store, this.o.api, { openNoteId: this.openNoteId });
      if (this.o.afterPass) await this.o.afterPass(store, this.o.api, pulled);
      this.failures = 0;
      this.set(this.idleKind());
      this.schedule(EVERY_MS);
    } catch (error) {
      const reason = error instanceof Stopped ? error.reason : classify(error);
      if (reason === "cancelled" || reason === "session") {
        this.set(this.idleKind());
      } else if (reason === "upgrade") {
        this.dead = true;
        this.clear();
        this.set("update_needed");
      } else {
        this.failures++;
        this.set("offline");
        this.schedule(this.backoff());
      }
    } finally {
      this.inPass = false;
    }
  }

  private backoff(): number {
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** (this.failures - 1));
    return Math.round(base * (0.5 + 0.5 * this.random()));
  }
}

function classify(error: unknown): StopReason | "cancelled" {
  if (error instanceof PassCancelled) return "cancelled";
  if (error instanceof SessionEndedError) return "session";
  if (error instanceof UpgradeRequiredError) return "upgrade";
  if (error instanceof NetworkError) return "network";
  if (error instanceof ApiError) return "server";
  return "server";
}
