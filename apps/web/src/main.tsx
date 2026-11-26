import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { LocalStore } from "../../mobile/src/store";
import { StoreProvider } from "../../mobile/src/store/provider";
import { record } from "../../mobile/src/diagnostics";
import { App } from "./app";
import { ErrorBoundary } from "./error-boundary";
import { setSharedStore } from "./shims/store-open";
import { openWebDb } from "./sqlite-db";
import { loadImage, saveImage } from "./storage";
import { SyncProvider } from "./sync";

/** Marks the app as started once its first render has been committed (see index.html). */
function Started() {
  useEffect(() => {
    (window as { __appStarted?: boolean }).__appStarted = true;
  }, []);
  return null;
}

async function start(): Promise<void> {
  const root = createRoot(document.getElementById("root")!);
  const sqlite3 = await sqlite3InitModule();
  const db = openWebDb(sqlite3, await loadImage());
  const store = new LocalStore(db, { newId: () => crypto.randomUUID() });
  setSharedStore(store);

  // Errors nobody caught are written to the on-device crash log.
  window.addEventListener("error", (e) => record(store, "error", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => record(store, "error", e.reason));

  // Save the database image shortly after every change, and when the page is hidden.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    timer = undefined;
    void saveImage(db.image()).catch(() => undefined);
  };
  store.subscribe(() => {
    timer ??= setTimeout(save, 1500);
  });
  // Closing the tab or switching away may not fire visibilitychange first (mobile browsers).
  window.addEventListener("pagehide", () => {
    if (timer) clearTimeout(timer);
    save();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (timer) clearTimeout(timer);
      save();
    }
  });

  root.render(
    <StoreProvider>
      <SyncProvider>
        <ErrorBoundary>
          <Started />
          <App />
        </ErrorBoundary>
      </SyncProvider>
    </StoreProvider>,
  );
}

void start();

// Keep the app's files so the page opens without a network (and can be installed).
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("sw.js").catch(() => undefined);
  });
}
