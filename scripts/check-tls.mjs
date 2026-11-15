// TLS evidence for the local Docker setup (P3a-api T31, AR9.AC4). It starts the compose profile
// "tls" as its own throwaway project (fresh volumes, a random database password that is never
// written to disk, the database on another host port), then checks:
//   1. HTTPS on 127.0.0.1:8443 works when the proxy's root certificate (copied out of the Caddy
//      container) is trusted, and fails when it is not;
//   2. plain HTTP on 127.0.0.1:8081 answers a redirect to HTTPS and serves nothing itself;
//   3. the api container behind the proxy publishes no port.
// Everything is removed afterwards (`down -v`). Usage: node scripts/check-tls.mjs [--keep]
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = join(root, "apps", "api");
const project = "note-api-tlscheck";
const keep = process.argv.includes("--keep");
const env = {
  ...process.env,
  POSTGRES_PASSWORD: randomBytes(18).toString("hex"),
  JWT_SIGNING_KEY: randomBytes(32).toString("base64"), // throwaway, in memory only
  DB_PORT: "55433",
  LOG_LEVEL: "warn",
};

/** @param {string[]} args @param {{ quiet?: boolean }} [opts] */
function compose(args, opts = {}) {
  const r = spawnSync("docker", ["compose", "-p", project, "--profile", "tls", ...args], {
    cwd: apiDir,
    env,
    encoding: "utf8",
    stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {typeof httpRequest | typeof httpsRequest} requestFn
 * @param {import("node:https").RequestOptions} options
 * @returns {Promise<{ status: number, headers: import("node:http").IncomingHttpHeaders, body: string }>}
 */
function get(requestFn, options) {
  return new Promise((resolve, reject) => {
    const req = requestFn(options, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (/** @type {string} */ c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

/** @type {{ name: string, ok: boolean, detail: string }[]} */
const results = [];
/** @param {string} name @param {boolean} ok @param {string} detail */
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

const tmp = mkdtempSync(join(tmpdir(), "note-tls-"));
let exitCode = 1;
try {
  console.log("starting db, api-tls and caddy (project " + project + ")...");
  if (compose(["up", "-d", "--build", "db", "api-tls", "caddy"]).status !== 0) {
    throw new Error("docker compose up failed");
  }

  // The proxy's root certificate, copied out of the container (Caddy creates it on first start).
  const certFile = join(tmp, "root.crt");
  let ca = "";
  for (let i = 0; i < 60 && !ca; i++) {
    const r = compose(["cp", "caddy:/data/caddy/pki/authorities/local/root.crt", certFile], {
      quiet: true,
    });
    if (r.status === 0) ca = readFileSync(certFile, "utf8");
    else await sleep(1000);
  }
  if (!ca.includes("BEGIN CERTIFICATE"))
    throw new Error("no root certificate in the Caddy container");

  /** @param {boolean} trust */
  const https = (trust) =>
    get(httpsRequest, {
      host: "127.0.0.1",
      port: 8443,
      path: "/health",
      servername: "localhost",
      headers: { Host: "localhost:8443" },
      ...(trust ? { ca } : {}),
    });

  // 1. HTTPS with the proxy's root certificate (the api may still be migrating: wait for ready).
  let ready = null;
  let lastError = "";
  for (let i = 0; i < 90 && !ready; i++) {
    try {
      const r = await https(true);
      if (r.status === 200) ready = r;
      else lastError = `status ${r.status}`;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    if (!ready) await sleep(1000);
  }
  record(
    "HTTPS on 127.0.0.1:8443 with the proxy's root certificate",
    ready !== null && ready.body.includes('"ready"'),
    ready ? `${ready.status} ${ready.body.trim()}` : lastError,
  );
  let untrusted = "";
  try {
    const r = await https(false);
    untrusted = `accepted (${r.status})`;
  } catch (e) {
    /** @type {NodeJS.ErrnoException} */
    const err = e instanceof Error ? e : new Error(String(e));
    untrusted = err.code ?? err.message;
  }
  record(
    "the same call without that certificate is refused",
    !untrusted.startsWith("accepted"),
    untrusted,
  );

  // 2. Plain HTTP only redirects.
  try {
    const r = await get(httpRequest, {
      host: "127.0.0.1",
      port: 8081,
      path: "/health",
      headers: { Host: "localhost" },
    });
    const location = String(r.headers.location ?? "");
    record(
      "plain HTTP on 127.0.0.1:8081 redirects to HTTPS",
      r.status >= 300 &&
        r.status < 400 &&
        location === "https://localhost:8443/health" &&
        !r.body.includes("ready"),
      `${r.status} Location: ${location}`,
    );
  } catch (e) {
    record("plain HTTP on 127.0.0.1:8081 redirects to HTTPS", false, String(e));
  }

  // 3. The api behind the proxy publishes no port.
  const ps = compose(["ps", "--format", "json", "api-tls"], { quiet: true });
  const rows = ps.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => /** @type {{ Publishers?: { PublishedPort: number }[] }} */ (JSON.parse(l)));
  const published = rows.flatMap((r) => (r.Publishers ?? []).filter((p) => p.PublishedPort > 0));
  record(
    "the api-tls container publishes no port",
    rows.length === 1 && published.length === 0,
    rows.length === 1
      ? `publishers: ${JSON.stringify(published)}`
      : `found ${rows.length} containers`,
  );

  exitCode = results.every((r) => r.ok) ? 0 : 1;
  console.log(exitCode === 0 ? "ALL TLS CHECKS PASSED" : "SOME TLS CHECKS FAILED");
} catch (e) {
  console.error("error:", e instanceof Error ? e.message : String(e));
  compose(["logs", "--tail", "20", "caddy", "api-tls"]);
} finally {
  if (!keep) compose(["down", "-v", "--remove-orphans"], { quiet: true });
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(exitCode);
