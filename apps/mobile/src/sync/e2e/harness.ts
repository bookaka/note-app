/**
 * Devices for the sync end-to-end suite: each one is the app's real store (node:sqlite), session
 * and sync loop, talking to the real server (NOTE_E2E_URL) with real fetch. A device can be taken
 * offline (its requests fail as with no network) and back.
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { LocalStore } from "../../store";
import type { Db } from "../../store/db";
import { openNodeDb } from "../../store/node-db";
import { plainText } from "../../note-text";
import { ApiClient, type ApiClientOptions, type FetchLike } from "../api";
import { SyncLoop } from "../loop";
import { MemoryStorage } from "../secure-storage";
import { SessionManager } from "../session";

export const env = {
  url: process.env.NOTE_E2E_URL ?? "",
  email: process.env.NOTE_E2E_EMAIL ?? "",
  password: process.env.NOTE_E2E_PASSWORD ?? "",
};

export interface Device {
  name: string;
  db: Db;
  store: LocalStore;
  api: ApiClient;
  session: SessionManager;
  loop: SyncLoop;
  online: boolean;
  /** One full pass now (push, pull, notices). */
  sync(): Promise<void>;
  /** The note's body text as this device has it. */
  text(noteId: string): string;
  /** What the app says its version is from now on (as if the server's minimum rose past it). */
  setClientVersion(v: string): void;
}

const realFetch: FetchLike = async (url, init) => {
  const r = await fetch(url, init);
  return { status: r.status, headers: r.headers, text: () => r.text() };
};

export async function makeDevice(
  name: string,
  o: { clientVersion?: string; db?: Db; signIn?: boolean; password?: string } = {},
): Promise<Device> {
  const db = o.db ?? openNodeDb();
  const store = new LocalStore(db);
  const ref: { session?: SessionManager } = {};
  const device = { online: true } as Device;
  const options: ApiClientOptions = {
    baseUrl: env.url,
    fetch: (url, init) =>
      device.online ? realFetch(url, init) : Promise.reject(new TypeError("offline")),
    clientVersion: o.clientVersion ?? "1.0.0",
    platform: "android",
    accessToken: () => ref.session!.accessToken(),
    onUnauthorized: () => ref.session!.refresh(),
    allowHttp: true,
  };
  const api = new ApiClient(options);
  const session = new SessionManager({ api, storage: new MemoryStorage(), store });
  ref.session = session;
  const loop = new SyncLoop({
    store,
    api,
    session,
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
  Object.assign(device, {
    name,
    db,
    store,
    api,
    session,
    loop,
    sync: () => loop.runNow(),
    setClientVersion: (v: string) => {
      options.clientVersion = v;
    },
    text: (noteId: string) => {
      const doc = new Y.Doc();
      for (const u of store.loadBody(noteId)) Y.applyUpdate(doc, u);
      return plainText(doc);
    },
  });
  if (o.signIn !== false) await session.signIn(env.email, o.password ?? env.password);
  return device;
}

/** Appends a paragraph to the note's body on this device, as the editor would. */
export function type(device: Device, noteId: string, words: string): void {
  const doc = new Y.Doc();
  for (const u of device.store.loadBody(noteId)) Y.applyUpdate(doc, u);
  const before = Y.encodeStateVector(doc);
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(words)]);
  const frag = doc.getXmlFragment(DOC_FRAGMENT_NAME);
  frag.insert(frag.length, [p]);
  device.store.appendBody(noteId, Y.encodeStateAsUpdate(doc, before), plainText(doc));
}

/** Waits until check() is true (polling), or fails after ms. */
export async function until(check: () => boolean, ms: number, what: string): Promise<number> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out after ${ms} ms waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  return Date.now() - start;
}

export function stopAll(...devices: Device[]): void {
  for (const d of devices) d.loop.stop();
}
