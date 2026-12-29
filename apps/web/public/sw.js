// The service worker (P13): the app's own files are kept so the page opens without a network.
// Pages and scripts are fetched fresh when online (checked with the server every time) and fall back to the kept copy; the server's API
// is never kept (it is another address, and notes live in the browser's database anyway).
const VERSION = "__VERSION__";
const CACHE = "note-web-" + VERSION;
const FILES = [
  "./",
  "app.js",
  "editor.js",
  "styles.css",
  "jakarta-400.woff2",
  "jakarta-600.woff2",
  "jakarta-700.woff2",
  "config.js",
  "sqlite3.wasm",
  "icon.svg",
  "manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // "reload": the new version keeps the files as the server has them now, not an older copy
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(
    // "no-cache": always ask the server whether the file changed (a cheap check when it did not),
    // so a copy a proxy told the browser to keep for hours never hides a new version
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit ?? caches.match("./"))),
  );
});

// Web Push: a task's reminder arrives from the server also when no page is open.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // not JSON: a plain notification
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "calmnote", {
      body: data.body || "",
      tag: data.tag || "reminder",
      icon: "icon.svg",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.focus();
      return self.clients.openWindow("./");
    }),
  );
});
