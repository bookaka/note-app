/**
 * Session and sync for the browser: the same ApiClient, SessionManager, SyncLoop, ItemSync and
 * LiveClient as the app, wired to browser parts (fetch, WebSocket, localStorage, the page's
 * visibility). Attachments, notices and live cursors are not part of the first web release.
 */
import { createContext, useContext, useEffect, useReducer, useState, type ReactNode } from "react";
import { ApiClient, type FetchLike } from "../../mobile/src/sync/api";
import { AttachmentSync } from "../../mobile/src/sync/attachments";
import { ItemSync } from "../../mobile/src/sync/items";
import { LiveClient, liveUrl, type PresentUser, type SocketLike } from "../../mobile/src/sync/live";
import { SyncLoop, type SyncStatus } from "../../mobile/src/sync/loop";
import { SessionManager, type SessionState } from "../../mobile/src/sync/session";
import { useStore } from "../../mobile/src/store/provider";
import { CACHE_DIR, webTransfer } from "./files";
import { localSecureStorage } from "./storage";

const CLIENT_VERSION = "0.0.0";

interface SyncContextValue {
  api: ApiClient;
  session: SessionManager;
  loop: SyncLoop;
  syncNow: () => Promise<void>;
  followNote: (
    noteId: string,
    stateVector: Uint8Array,
    onUpdate: (update: Uint8Array) => void,
    more?: {
      onPresence?: (users: PresentUser[]) => void;
      onCursor?: (c: { from: string; userId: string; email: string; cursor: string }) => void;
      stateVector?: () => Uint8Array;
    },
  ) => () => void;
  sendBodies: (noteId: string) => void;
  /** Shares this browser's cursor in the open note. */
  sendCursor: (noteId: string, cursor: string | null) => void;
  /** Attachment uploads and downloads. */
  attachments: AttachmentSync;
}

const SyncContext = createContext<SyncContextValue | null>(null);
/** False until the saved session has been looked at (so a signed-in person never sees the sign-in page flash). */
const ReadyContext = createContext(false);

declare global {
  interface Window {
    NOTE_CONFIG?: { apiUrl?: string };
  }
}

export function apiUrl(): string {
  return (window.NOTE_CONFIG?.apiUrl ?? "http://localhost:8080").replace(/\/+$/, "");
}

const platformFetch: FetchLike = (url, init) => fetch(url, init);

export function SyncProvider({
  children,
  guest = false,
}: {
  children: ReactNode;
  /** A note link in a tab of its own: no session and no syncing, the app may be open elsewhere. */
  guest?: boolean;
}) {
  const store = useStore();
  const [value] = useState<SyncContextValue>(() => {
    const ref: { session?: SessionManager } = {};
    const base = apiUrl();
    const api = new ApiClient({
      baseUrl: base,
      fetch: platformFetch,
      clientVersion: CLIENT_VERSION,
      platform: "web",
      accessToken: () => ref.session?.accessToken() ?? Promise.resolve(null),
      onUnauthorized: () => ref.session?.refresh() ?? Promise.resolve(false),
      allowHttp: base.startsWith("http://localhost") || base.startsWith("http://127.0.0.1"),
    });
    const session = new SessionManager({ api, storage: localSecureStorage(), store });
    ref.session = session;
    const items = new ItemSync(store, api);
    const attachments = new AttachmentSync({
      store,
      api,
      accessToken: () => session.accessToken(),
      refresh: () => session.refresh().catch(() => false),
      transfer: webTransfer,
      cacheDir: CACHE_DIR,
    });
    const loop = new SyncLoop({
      store,
      api,
      session,
      now: Date.now,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      afterPass: async () => {
        await attachments.uploadPending().catch(() => 0);
        await items.run().catch(() => undefined);
      },
    });
    const listeners = new Map<string, (update: Uint8Array) => void>();
    const follows = new Map<
      string,
      {
        onPresence?: (u: PresentUser[]) => void;
        onCursor?: (c: { from: string; userId: string; email: string; cursor: string }) => void;
        stateVector?: () => Uint8Array;
      }
    >();
    let live: LiveClient | null = null;
    const liveClient = () =>
      (live ??= new LiveClient({
        url: liveUrl(api.baseUrl),
        createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
        accessToken: () => session.accessToken(),
        clientVersion: CLIENT_VERSION,
        onUpdate: (noteId, update) => listeners.get(noteId)?.(update),
        onAck: (r) => store.markBodiesSent([Number(r)]),
        onRejected: (r) => store.markBodiesSent([Number(r.ref)]),
        onSessionEnded: () => void session.refresh().catch(() => undefined),
        onUpgradeRequired: () => void loop.runNow(),
        onOpenDenied: (noteId) => {
          if (loop.openNoteId === noteId) loop.openNoteId = undefined;
          void loop.runNow();
        },
        onOpened: (noteId) => {
          if (listeners.has(noteId)) loop.openNoteId = noteId;
        },
        onPresence: (noteId, users) => follows.get(noteId)?.onPresence?.(users),
        onCursor: (noteId, c) => follows.get(noteId)?.onCursor?.(c),
        stateVectorOf: (noteId) => follows.get(noteId)?.stateVector?.(),
      }));
    session.subscribe(() => {
      if (session.state !== "signed_in") {
        live?.close();
        live = null;
      }
    });
    return {
      api,
      session,
      loop,
      attachments,
      sendCursor: (noteId, cursor) => live?.sendCursor(noteId, cursor),
      syncNow: () => loop.runNow(),
      followNote: (noteId, stateVector, onUpdate, more) => {
        listeners.set(noteId, onUpdate);
        follows.set(noteId, more ?? {});
        loop.openNoteId = noteId;
        liveClient().follow(noteId, stateVector);
        return () => {
          listeners.delete(noteId);
          follows.delete(noteId);
          live?.unfollow(noteId);
          if (loop.openNoteId === noteId) loop.openNoteId = undefined;
        };
      },
      sendBodies: (noteId) => {
        if (!live) return;
        for (const b of store.pendingBodies(20, noteId)) live.send(noteId, b.data, String(b.id));
      },
    };
  });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (guest) {
      setReady(true);
      return;
    }
    value.session
      .restore()
      .catch(() => undefined)
      .finally(() => {
        setReady(true);
        if (!document.hidden) value.loop.start();
      });
    const onVisible = () => {
      if (document.hidden) value.loop.stop();
      else value.loop.start();
    };
    document.addEventListener("visibilitychange", onVisible);
    // The connection is back: try at once instead of waiting out the retry delay.
    const onOnline = () => void value.loop.runNow();
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      value.loop.stop();
    };
  }, [value, guest]);
  return (
    <SyncContext.Provider value={value}>
      <ReadyContext.Provider value={ready}>{children}</ReadyContext.Provider>
    </SyncContext.Provider>
  );
}

export interface SessionView extends SyncContextValue {
  ready: boolean;
  state: SessionState;
  email: string | null;
}

export function useSession(): SessionView {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useSession outside SyncProvider");
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ctx.session.subscribe(rerender), [ctx]);
  const ready = useContext(ReadyContext);
  return { ...ctx, ready, state: ctx.session.state, email: ctx.session.email };
}

export function useSyncStatus(): SyncStatus {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useSyncStatus outside SyncProvider");
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ctx.loop.subscribe(rerender), [ctx]);
  return ctx.loop.status;
}
