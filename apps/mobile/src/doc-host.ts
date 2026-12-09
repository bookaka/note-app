/**
 * DocHost: the app-side owner of one note's Yjs document.
 *
 * The editor in the web view has its own Y.Doc (the editor binding needs it there). DocHost keeps
 * a mirror in the React Native layer, which is what gets persisted and synced, so a note can be
 * stored and synced without the editor open. It sits between three things:
 *   web view <-> this document <-> (sync client, persistence)
 *
 * Saving appends only what changed since the last save (merged into one update) together with the
 * note's plain text, so the local store keeps the body as an update log, as the server does.
 *
 * Update origins keep it loop-free: edits that come from the web view are applied here with the
 * origin "webview" and are not sent back to it; every other change (for example from the network)
 * is forwarded to the web view.
 */
import * as Y from "yjs";
import { base64ToBytes, bytesToBase64, type BridgeMessage } from "@note/shared";
import { plainText } from "./note-text";
import { replaceWithVersion } from "./versions";

/** The part of EditorBridge that DocHost uses (so tests can fake it). */
export interface BridgeLike {
  send(message: BridgeMessage): void;
  onMessage(listener: (message: BridgeMessage) => void): () => void;
}

/** Where a note's body is kept (the local store in the app, memory in tests). */
export interface BodyPersistence {
  /** Every stored update of the note, oldest first. */
  load(): Uint8Array[];
  /** Stores one update (the edits since the last save) and the note's plain text. */
  append(update: Uint8Array, text: string): void;
  /** Stores an update another device made (already on the server: never sent again). */
  storeRemote?(update: Uint8Array): void;
}

export interface DocHostOptions {
  bridge: BridgeLike;
  persistence: BodyPersistence;
  /** Wait this long after the last edit before writing (default 300 ms). */
  debounceMs?: number;
}

export const ORIGIN_WEBVIEW = "webview";
/** Updates from the server (the live socket): shown, stored as sent, never sent back. */
export const ORIGIN_REMOTE = "remote";
const ORIGIN_RESTORE = Symbol("restore");
/** An edit already stored by someone else in this app (the widget, P12): shown, not stored again. */
const ORIGIN_STORED = Symbol("stored");

export class DocHost {
  readonly doc = new Y.Doc();
  private readonly bridge: BridgeLike;
  private readonly persistence: BodyPersistence;
  private readonly debounceMs: number;
  /** Updates since the last successful save. */
  private queued: Uint8Array[] = [];

  private offBridge: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private started = false;

  constructor(options: DocHostOptions) {
    this.bridge = options.bridge;
    this.persistence = options.persistence;
    this.debounceMs = options.debounceMs ?? 300;
  }

  /** Load the stored state, then start listening to the web view and to document changes. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.load();
    this.offBridge = this.bridge.onMessage(this.handleBridgeMessage);
    this.doc.on("update", this.handleDocUpdate);
  }

  /** Write any pending state now. */
  async flush(): Promise<void> {
    this.clearTimer();
    if (this.dirty) await this.persist();
  }

  /** Flush, then stop listening. */
  async stop(): Promise<void> {
    await this.flush();
    this.offBridge?.();
    this.offBridge = null;
    this.doc.off("update", this.handleDocUpdate);
    this.started = false;
  }

  /**
   * Restores a saved version (P10): the text is replaced as one local edit, so the web view shows it
   * and it is stored and synced like typing. Returns the state from before, to undo with.
   */
  restore(versionState: Uint8Array): Uint8Array | null {
    try {
      // what the note was a moment ago, so that the restore can be undone
      const before = Y.encodeStateAsUpdate(this.doc);
      replaceWithVersion(this.doc, versionState, ORIGIN_RESTORE);
      return before;
    } catch (error) {
      console.warn(`doc-host: could not restore a version: ${errorName(error)}`);
      return null;
    }
  }

  /** Shows an update that is already in the store (a to-do checked on the widget, P12). */
  applyStored(update: Uint8Array): void {
    try {
      Y.applyUpdate(this.doc, update, ORIGIN_STORED);
    } catch (error) {
      console.warn(`doc-host: could not apply a stored update: ${errorName(error)}`);
    }
  }

  /** Applies an update from the server: the web view shows it, and it is stored as already sent. */
  applyRemote(update: Uint8Array): void {
    try {
      Y.applyUpdate(this.doc, update, ORIGIN_REMOTE);
    } catch (error) {
      console.warn(`doc-host: could not apply an update from the server: ${errorName(error)}`);
    }
  }

  private async load(): Promise<void> {
    let stored: Uint8Array[];
    try {
      stored = this.persistence.load();
    } catch (error) {
      console.warn(`doc-host: could not read the stored note: ${errorName(error)}`);
      return;
    }
    for (const update of stored) {
      try {
        Y.applyUpdate(this.doc, update);
      } catch (error) {
        console.warn(
          `doc-host: skipped a stored update that could not be read: ${errorName(error)}`,
        );
      }
    }
  }

  private readonly handleBridgeMessage = (message: BridgeMessage): void => {
    try {
      if (message.type === "ready") {
        // The page announces itself (more than once, by design): always answer with the state.
        this.bridge.send({ type: "init", state: bytesToBase64(Y.encodeStateAsUpdate(this.doc)) });
      } else if (message.type === "update") {
        Y.applyUpdate(this.doc, base64ToBytes(message.update), ORIGIN_WEBVIEW);
      }
    } catch (error) {
      console.warn(`doc-host: could not handle a web view message: ${errorName(error)}`);
    }
  };

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin !== ORIGIN_WEBVIEW) {
      this.bridge.send({ type: "update", update: bytesToBase64(update) });
    }
    if (origin === ORIGIN_REMOTE) {
      try {
        this.persistence.storeRemote?.(update);
      } catch (error) {
        console.warn(`doc-host: could not store an update from the server: ${errorName(error)}`);
      }
      return; // not a local edit: the server has it
    }
    if (origin === ORIGIN_STORED) return; // already stored (and queued for the server)
    this.queued.push(update);
    this.dirty = true;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.persist();
    }, this.debounceMs);
  };

  private async persist(): Promise<void> {
    if (this.queued.length === 0) {
      this.dirty = false;
      return;
    }
    const batch = this.queued;
    try {
      this.persistence.append(Y.mergeUpdates(batch), plainText(this.doc));
      this.queued = this.queued.slice(batch.length);
      this.dirty = this.queued.length > 0;
    } catch (error) {
      // Keep the edits queued and try again after the next change.
      this.dirty = true;
      console.warn(`doc-host: could not write the note: ${errorName(error)}`);
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "";
}
