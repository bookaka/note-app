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
import { claimImage, loadImage, saveImage } from "./storage";
import { leaveTab, showMoved, takeTab } from "./single-tab";
import { SyncProvider } from "./sync";
import { showToast } from "./toast";
import { resolveLanguage, translate } from "../../mobile/src/i18n";

/** Marks the app as started once its first render has been committed (see index.html). */
function Started() {
  useEffect(() => {
    (window as { __appStarted?: boolean }).__appStarted = true;
  }, []);
  return null;
}

const isNoteLink = () => /^#\/?s\/./.test(location.hash);

async function start(): Promise<void> {
  const box = document.getElementById("root")!;
  // A note link only reads: it needs no turn, keeps nothing, and going on into the app starts it.
  const guest = isNoteLink();
  let letGo = () => Promise.resolve();
  if (guest) {
    window.addEventListener("hashchange", () => {
      if (!isNoteLink()) location.reload();
    });
  } else if (!(await takeTab(() => letGo()))) {
    (window as { __appStarted?: boolean }).__appStarted = true;
    showMoved(box);
    return;
  }
  const root = createRoot(box);
  const sqlite3 = await sqlite3InitModule();
  if (!guest) await claimImage();
  const db = openWebDb(sqlite3, await loadImage());
  const store = new LocalStore(db, { newId: () => crypto.randomUUID() });
  setSharedStore(store);

  // Errors nobody caught are written to the on-device crash log.
  window.addEventListener("error", (e) => record(store, "error", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => record(store, "error", e.reason));

  // Save the database image shortly after every change, and when the page is hidden.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let mine = !guest;
  let saveFailed = false;
  const save = () => {
    timer = undefined;
    if (!mine) return;
    saveImage(db.image())
      .then((kept) => {
        saveFailed = false;
        if (!kept && mine) leaveTab(); // another tab has the app now
      })
      .catch(() => {
        // (a full disk, a private window) said once, not with every change
        if (saveFailed) return;
        saveFailed = true;
        const lang = resolveLanguage(store.getSetting("language"), [...navigator.languages]);
        showToast(translate(lang, "webSaveFailed"));
      });
  };
  // Another tab wants the app: what is open is closed (which stores its last edits), then saved.
  letGo = async () => {
    root.unmount();
    await new Promise((r) => setTimeout(r, 50));
    clearTimeout(timer);
    mine = false;
    await saveImage(db.image());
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
      <SyncProvider guest={guest}>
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
