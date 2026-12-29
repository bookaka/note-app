// Bundles the web version (P13) into apps/web/dist: index.html, app.js, editor.js (the editor page,
// loaded after the app), styles.css, the SQLite WebAssembly file and config.js (the server address). The web app reuses the app's store, sync and
// task code from apps/mobile/src; the few React Native / Expo modules that code touches are swapped
// for browser versions (apps/web/src/shims).
// Run: node scripts/build-web.mjs   (WEB_API_URL sets the server address, default http://localhost:8080)
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "apps", "web");
// WEB_OUT puts the build somewhere else (the end-to-end tests build two, each in its own place).
const dist = process.env.WEB_OUT ? resolve(process.env.WEB_OUT) : join(web, "dist");
mkdirSync(dist, { recursive: true });

/** @param {string} name */
const shim = (name) => join(web, "src", "shims", name);
const alias = new Map([
  ["react-native", shim("react-native.ts")],
  ["expo-localization", shim("expo-localization.ts")],
]);
const openShim = shim("store-open.ts");

// Each build's files get their own address (?v=), so a browser that was told to keep app.js for
// hours (Cloudflare's Browser Cache TTL overrides the server's no-cache on .js) still loads the new one:
// index.html is never kept, and it names the new addresses.
const version = String(Date.now());
/** @param {string} f */
const versioned = (f) => `${f}?v=${version}`;

/** @type {import("esbuild").Plugin} */
const swap = {
  name: "swap-native-modules",
  setup(b) {
    b.onResolve({ filter: /^(react-native|expo-localization)$/ }, (args) => ({
      path: alias.get(args.path),
    }));
    // the editor page is a file of its own, built below
    b.onResolve({ filter: /editor-html\.generated$/ }, () => ({
      path: `./${versioned("editor.js")}`,
      external: true,
    }));
    // apps/mobile/src/store/open.ts opens the phone's database; the browser has its own.
    b.onResolve({ filter: /(^|\/)open$/ }, (args) => {
      if (!args.importer.replaceAll("\\", "/").includes("/apps/mobile/src/store/"))
        return undefined;
      return { path: openShim };
    });
  },
};

await build({
  entryPoints: [join(web, "src", "main.tsx")],
  outfile: join(dist, "app.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: process.env.WEB_DEV !== "1",
  sourcemap: process.env.WEB_DEV === "1",
  jsx: "automatic",
  define: {
    "process.env.NODE_ENV": '"production"',
    __DEV__: "false",
    // WEB_PREVIEW=1 skips the sign-in gate, to look at the screens without a server (never for a release).
    __PREVIEW__: process.env.WEB_PREVIEW === "1" ? "true" : "false",
  },
  plugins: [swap],
  logLevel: "warning",
});

await build({
  entryPoints: [join(root, "apps", "mobile", "src", "editor-html.generated.ts")],
  outfile: join(dist, "editor.js"),
  format: "esm",
  target: "es2022",
  minify: true,
  logLevel: "warning",
});

copyFileSync(join(web, "src", "styles.css"), join(dist, "styles.css"));
writeFileSync(
  join(dist, "index.html"),
  readFileSync(join(web, "public", "index.html"), "utf8")
    .replace('href="styles.css"', `href="${versioned("styles.css")}"`)
    .replace('src="config.js"', `src="${versioned("config.js")}"`)
    .replace('src="app.js"', `src="${versioned("app.js")}"`),
);
for (const f of [
  "manifest.webmanifest",
  "icon.svg",
  "icon-192.png",
  "icon-512.png",
  "maskable-512.png",
  "apple-touch-icon.png",
  "favicon-32.png",
  "favicon.ico",
  "og.png",
  // pages the store listing links to
  "privacy.html",
  "delete-account.html",
]) {
  copyFileSync(join(web, "public", f), join(dist, f));
}
// the typeface: the files the editor page carries inside it
for (const w of [400, 600, 700]) {
  const f = `jakarta-${w}.woff2`;
  copyFileSync(join(root, "apps", "mobile", "editor-web", "fonts", f), join(dist, f));
}
writeFileSync(
  join(dist, "sw.js"),
  readFileSync(join(web, "public", "sw.js"), "utf8")
    .replace("__VERSION__", version)
    .replace(/"(app\.js|editor\.js|styles\.css|config\.js)"/g, (_m, f) => `"${versioned(f)}"`),
);
copyFileSync(
  join(root, "node_modules", "@sqlite.org", "sqlite-wasm", "dist", "sqlite3.wasm"),
  join(dist, "sqlite3.wasm"),
);
const api = process.env.WEB_API_URL ?? "http://localhost:8080";
writeFileSync(
  join(dist, "config.js"),
  `window.NOTE_CONFIG = ${JSON.stringify({ apiUrl: api })};\n`,
);
console.log(
  "build-web: wrote " +
    resolve(dist) +
    " (" +
    Math.round(readFileSync(join(dist, "app.js")).length / 1024) +
    " KB app.js)",
);
