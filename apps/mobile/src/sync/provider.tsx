/**
 * React access to the session and sync: one ApiClient, one SessionManager (restored from secure
 * storage at start) and one SyncLoop for the app. The loop runs while the app is in the foreground
 * (AppState "active") and stops in the background. The server address is the one built into the app (app.json
 * `extra.serverUrl`); development builds can change it in Settings and may use http://.
 */
import Constants from "expo-constants";
import { createContext, useContext, useEffect, useReducer, useState, type ReactNode } from "react";
import { AppState, Platform } from "react-native";
import { useStore } from "../store/provider";
import { ApiClient, SessionEndedError, UpgradeRequiredError, type FetchLike } from "./api";
import { LiveClient, liveUrl, type SocketLike } from "./live";
import { SyncLoop, type SyncStatus } from "./loop";
import { fetchNotices, markRead, type Notice } from "./notices";
import { expoSecureStorage } from "./secure-storage";
import { chooseServerUrl } from "./server-url";
import { SessionManager, type SessionState } from "./session";

interface SyncContextValue {
  api: ApiClient;
  session: SessionManager;
  loop: SyncLoop;
  notices: NoticeBoard;
  /** Runs a sync pass now and resolves when it is over. */
  syncNow: () => Promise<void>;
  /** Follows a note on the live socket while it is open; returns the function that stops. */
  followNote: (
    noteId: string,
    stateVector: Uint8Array,
    onUpdate: (update: Uint8Array) => void,
  ) => () => void;
  /** Sends the open note's unsent body rows over the socket (marked sent on ack). */
  sendBodies: (noteId: string) => void;
}

const SyncContext = createContext<SyncContextValue | null>(null);

/** The server address: the built-in one, or in development builds the one set in Settings. */
export function serverUrl(setting: string | null): string {
  const extra = (Constants.expoConfig?.extra ?? {}) as { serverUrl?: string };
  return chooseServerUrl(__DEV__, setting, extra.serverUrl);
}

const platformFetch: FetchLike = (url, init) => fetch(url, init);

export function SyncProvider({ children }: { children: ReactNode }) {
  const store = useStore();
  const [value] = useState<SyncContextValue>(() => {
    const ref: { session?: SessionManager } = {};
    const api = new ApiClient({
      baseUrl: serverUrl(store.getSetting("serverUrl")),
      fetch: platformFetch,
      clientVersion: Constants.expoConfig?.version ?? "0.0.0",
      platform: Platform.OS,
      accessToken: () => ref.session?.accessToken() ?? Promise.resolve(null),
      onUnauthorized: () => ref.session?.refresh() ?? Promise.resolve(false),
      allowHttp: __DEV__,
    });
    const session = new SessionManager({ api, storage: expoSecureStorage(), store });
    ref.session = session;
    const notices = new NoticeBoard(api);
    const loop = new SyncLoop({
      store,
      api,
      session,
      now: Date.now,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      // The notices step: on the first pass, then when the feed says a notice was made.
      afterPass: (_store, _api, pulled) => notices.refresh(pulled.notices > 0),
    });
    const listeners = new Map<string, (update: Uint8Array) => void>();
    let live: LiveClient | null = null;
    const liveClient = () =>
      (live ??= new LiveClient({
        url: liveUrl(api.baseUrl),
        createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
        accessToken: () => session.accessToken(),
        clientVersion: Constants.expoConfig?.version ?? "0.0.0",
        onUpdate: (noteId, update) => listeners.get(noteId)?.(update),
        onAck: (ref) => store.markBodiesSent([Number(ref)]),
        // Refused (deleted: the server made a recovered copy, which the feed brings; too large;
        // invalid): it can never be taken, so it is not sent again.
        onRejected: (r) => store.markBodiesSent([Number(r.ref)]),
        onSessionEnded: () => void session.refresh().catch(() => undefined),
        onUpgradeRequired: () => void loop.runNow(),
      }));
    session.subscribe(() => {
      if (session.state !== "signed_in") {
        live?.close();
        live = null;
        notices.clear();
      }
    });
    return {
      api,
      session,
      loop,
      notices,
      syncNow: () => loop.runNow(),
      followNote: (noteId, stateVector, onUpdate) => {
        listeners.set(noteId, onUpdate);
        loop.openNoteId = noteId;
        liveClient().follow(noteId, stateVector);
        return () => {
          listeners.delete(noteId);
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
  useEffect(() => {
    value.session
      .restore()
      .catch((error: unknown) => {
        console.warn(`session: restore failed: ${error instanceof Error ? error.name : ""}`);
      })
      .finally(() => {
        if (AppState.currentState === "active") value.loop.start();
      });
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") value.loop.start();
      else value.loop.stop();
    });
    return () => {
      sub.remove();
      value.loop.stop();
    };
  }, [value]);
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export interface SessionView extends SyncContextValue {
  state: SessionState;
  email: string | null;
  /** Changes the server address (development builds) and remembers it. */
  setServerUrl: (url: string) => void;
}

/** The session, re-rendering when it changes (sign-in, refresh failure, sign-out). */
export function useSession(): SessionView {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useSession outside SyncProvider");
  const store = useStore();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ctx.session.subscribe(rerender), [ctx]);
  return {
    ...ctx,
    state: ctx.session.state,
    email: ctx.session.email,
    setServerUrl: (url) => {
      store.setSetting("serverUrl", url.trim());
      ctx.api.setBaseUrl(serverUrl(url.trim()));
    },
  };
}

/** The sync status, re-rendering when it changes. */
export function useSyncStatus(): SyncStatus {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useSyncStatus outside SyncProvider");
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ctx.loop.subscribe(rerender), [ctx]);
  return ctx.loop.status;
}

/** The unread notices of the signed-in account, kept in memory (the server holds them). */
export class NoticeBoard {
  items: Notice[] = [];
  private loaded = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly api: ApiClient) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  /** Fetches the unread notices when never fetched yet, or when there is news. */
  async refresh(news: boolean): Promise<void> {
    if (this.loaded && !news) return;
    try {
      this.items = await fetchNotices(this.api);
      this.loaded = true;
      this.notify();
    } catch (error) {
      if (error instanceof SessionEndedError || error instanceof UpgradeRequiredError) throw error;
      // Not worth failing the pass: tried again with the next news.
    }
  }

  async dismiss(id: string): Promise<void> {
    await markRead(this.api, id);
    this.items = this.items.filter((n) => n.id !== id);
    this.notify();
  }

  clear(): void {
    this.items = [];
    this.loaded = false;
    this.notify();
  }
}

/** The unread notices, re-rendering when they change. */
export function useNotices(): NoticeBoard {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error("useNotices outside SyncProvider");
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ctx.notices.subscribe(rerender), [ctx]);
  return ctx.notices;
}
