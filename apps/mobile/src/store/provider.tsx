/**
 * React access to the local store: one LocalStore for the app, queries that re-run after every
 * write, and the translation hook (the language comes from the store's setting and the phone).
 */
import { getLocales } from "expo-localization";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  formatRelativeDate,
  resolveLanguage,
  translate,
  type Language,
  type MessageKey,
} from "../i18n";
import type { LocalStore } from "./index";
import { openLocalStore } from "./open";
import { sameValue, watchQuery, type QueryWatch } from "./watch";

const StoreContext = createContext<LocalStore | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(openLocalStore);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): LocalStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore outside StoreProvider");
  return store;
}

/** Runs read against the store now, and re-renders after a write only when its result changed. */
export function useStoreQuery<T>(read: (store: LocalStore) => T): T {
  const store = useStore();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const readRef = useRef(read);
  readRef.current = read;
  const value = read(store);
  const rendered = useRef(value);
  rendered.current = value;
  const watch = useRef<QueryWatch<T> | null>(null);
  useEffect(() => {
    const w = watchQuery(store, (s) => readRef.current(s), rerender);
    watch.current = w;
    // A write between this render and now would otherwise go unseen.
    if (!sameValue(readRef.current(store), rendered.current)) rerender();
    return () => {
      w.stop();
      watch.current = null;
    };
  }, [store]);
  // What this render shows is what later results are compared with.
  useEffect(() => {
    watch.current?.seen(value);
  });
  return value;
}

export interface Translator {
  lang: Language;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  date: (ms: number) => string;
}

export function useT(): Translator {
  const setting = useStoreQuery((s) => s.getSetting("language"));
  const lang = resolveLanguage(
    setting,
    getLocales().map((l) => l.languageTag),
  );
  return useMemo(
    () => ({
      lang,
      t: (key, params) => translate(lang, key, params),
      date: (ms) => formatRelativeDate(lang, ms, Date.now()),
    }),
    [lang],
  );
}
