// The service worker (P13): the app's own files are kept so the page opens without a network.
// Pages and scripts are fetched fresh when online and fall back to the kept copy; the server's API
// is never kept (it is another address, and notes live in the browser's database anyway).
const VERSION = "__VERSION__";
const CACHE = "note-web-" + VERSION;
const FILES = [
  "./",
  "app.js",
  "styles.css",
  "config.js",
  "sqlite3.wasm",
  "icon.svg",
  "manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES))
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
    fetch(req)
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
