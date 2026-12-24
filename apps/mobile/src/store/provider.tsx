/**
 * React access to the local store: one LocalStore for the app, queries that re-run after every
 * write, and the translation hook (the language comes from the store's setting and the phone).
 */
import { useLocales } from "expo-localization";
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
import { sharedStore } from "./open";
import { sameValue, watchQuery, type QueryWatch } from "./watch";

const StoreContext = createContext<LocalStore | null>(null);
const TranslatorContext = createContext<Translator | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [store] = useState(sharedStore);
  return (
    <StoreContext.Provider value={store}>
      <TranslatorProvider>{children}</TranslatorProvider>
    </StoreContext.Provider>
  );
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
  const rendered = useRef({ value, revision: store.revision });
  rendered.current = { value, revision: store.revision };
  const watch = useRef<QueryWatch<T> | null>(null);
  useEffect(() => {
    const shown = rendered.current;
    const w = watchQuery(store, (s) => readRef.current(s), rerender, shown.value);
    watch.current = w;
    // A write between this render and now would otherwise go unseen.
    if (store.revision !== shown.revision && !sameValue(readRef.current(store), shown.value)) {
      rerender();
    }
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

/** Works the language out once for the whole app: every row of every list asks for it. */
function TranslatorProvider({ children }: { children: ReactNode }) {
  const setting = useStoreQuery((s) => s.getSetting("language"));
  const lang = resolveLanguage(
    setting,
    useLocales().map((l) => l.languageTag),
  );
  const translator = useMemo<Translator>(
    () => ({
      lang,
      t: (key, params) => translate(lang, key, params),
      date: (ms) => formatRelativeDate(lang, ms, Date.now()),
    }),
    [lang],
  );
  return <TranslatorContext.Provider value={translator}>{children}</TranslatorContext.Provider>;
}

export function useT(): Translator {
  const translator = useContext(TranslatorContext);
  if (!translator) throw new Error("useT outside StoreProvider");
  return translator;
}
