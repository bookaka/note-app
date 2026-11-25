// A tiny static server for apps/web/dist (development): node scripts/serve-web.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "web", "dist");
const port = Number(process.argv[2] ?? 5173);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const BACK = String.fromCharCode(92);
  const rel = decodeURIComponent(url.pathname)
    .split("/")
    .filter((p) => p !== "" && p !== ".." && !p.includes(BACK))
    .join("/");
  const file = join(dist, rel === "" ? "index.html" : rel);
  if (!file.startsWith(dist)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": types[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`serve-web: http://localhost:${port}`));
