#!/usr/bin/env node
// Web end-to-end run (Playwright, a real browser).
//
// 1. Builds the web app twice: without the sign-in gate (the "local" project: everything that lives in
//    the browser) and for real against a server (the "live" project).
// 2. For the live project: a throwaway database (scripts/testdb.mjs, as in sync-e2e), the Go server on a
//    free port that lets the test site's origin in (CORS), and one account with a random password.
// 3. Runs apps/web/e2e (`--project=local` or `--project=live` as an argument runs one of them).
// 4. Always: the server stopped, the database dropped, the files removed.
//
// A browser: Playwright's own (`npx playwright install chromium`), or an installed one with
// E2E_CHANNEL=msedge or chrome. Nothing secret is printed or written to the repository.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stopTestDb, testDatabase } from "./testdb.mjs";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const apiDir = join(root, "apps", "api");
const attachmentsDir = join(tmpdir(), `note-api-webe2e-attachments-${process.pid}`);
const exe = join(
  tmpdir(),
  `note-api-webe2e-${process.pid}${process.platform === "win32" ? ".exe" : ""}`,
);
const mailDir = join(tmpdir(), `note-api-webe2e-mail-${process.pid}`);
const LIVE_ORIGIN = "http://localhost:5198";

/** @param {string} message */
function fail(message) {
  console.error(`web-e2e: ${message}`);
  process.exitCode = 1;
}

/**
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function go(args, env = {}) {
  const r = spawnSync("go", args, {
    cwd: apiDir,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(`go ${args[0]} failed: ${(r.stderr || "").trim().split("\n").pop()}`);
  return r.stdout.trim();
}

/** @param {Record<string, string>} env */
function build(env) {
  const r = spawnSync("node", ["scripts/build-web.mjs"], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  if (r.status !== 0) throw new Error("the web build failed");
}

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });
}

/**
 * @param {string} url
 * @param {number} ms
 */
async function waitHealthy(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(`${url}/health`)).status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("the server did not become healthy");
}

/**
 * @param {string} url
 * @param {number} ms
 */
async function waitReachable(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      await fetch(url);
      return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} did not start`);
}

/**
 * @param {string} dbUrl
 * @param {string} email
 * @param {string} password
 * @returns {Promise<void>}
 */
function bootstrap(dbUrl, email, password) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, ["admin", "bootstrap", "--email", email], {
      cwd: apiDir,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: ["pipe", "ignore", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("exit", (code) =>
      code === 0
        ? resolve(undefined)
        : reject(new Error(`bootstrap failed: ${err.trim().split("\n").pop()}`)),
    );
    p.stdin.end(`${password}\n`);
  });
}

/** @param {Record<string, string>} env */
function playwright(env) {
  const args = process.argv.slice(2);
  return spawnSync(
    process.execPath,
    [
      join(root, "node_modules", "@playwright", "test", "cli.js"),
      "test",
      "-c",
      "apps/web/e2e/playwright.config.ts",
      ...args,
    ],
    { cwd: root, env: { ...process.env, ...env }, stdio: "inherit" },
  );
}

async function main() {
  const only = process.argv.slice(2).find((a) => a.startsWith("--project="));
  const wantLive = only === undefined || only === "--project=live";
  try {
    build({ WEB_PREVIEW: "1", WEB_OUT: "apps/web/dist-e2e-local" });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return;
  }
  if (!wantLive) {
    if (playwright({}).status !== 0) fail("the end-to-end tests failed");
    return;
  }

  let testDb;
  try {
    testDb = testDatabase();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return;
  }
  process.env.TEST_DATABASE_ADMIN_URL = testDb.url;
  let dbUrl = null;
  let server = null;
  let gemini = null;
  let smtp = null;
  try {
    // sign-up and forgotten passwords: a stand-in mail service that writes the emails to a folder
    mkdirSync(mailDir);
    const smtpPort = await freePort();
    smtp = spawn(
      process.execPath,
      [join(root, "scripts", "fake-smtp.mjs"), String(smtpPort), mailDir],
      { stdio: "ignore" },
    );
    // the notes chat talks to a stand-in Gemini server (no key, no network) when "ask your notes" is on
    // (its own process: the test run below blocks this one, which could not answer meanwhile)
    if (process.env.E2E_EMBED_URL) {
      const geminiPort = await freePort();
      const child = spawn(
        process.execPath,
        [join(root, "scripts", "fake-gemini.mjs"), String(geminiPort)],
        { stdio: "ignore" },
      );
      gemini = { url: `http://127.0.0.1:${geminiPort}`, child };
      await waitReachable(gemini.url, 15_000);
    }
    go(["build", "-o", exe, "./cmd/api"]);
    dbUrl = go(["run", "-tags", "e2e", "./cmd/e2edb", "create"]);
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    server = spawn(exe, [], {
      cwd: apiDir,
      env: {
        ...process.env,
        DATABASE_URL: dbUrl,
        JWT_SIGNING_KEY: randomBytes(32).toString("base64"),
        API_ADDR: `127.0.0.1:${port}`,
        MIGRATE_ON_START: "true",
        LOG_LEVEL: "warn",
        CORS_ALLOWED_ORIGINS: LIVE_ORIGIN,
        ATTACHMENTS_DIR: attachmentsDir,
        WEB_URL: LIVE_ORIGIN,
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(smtpPort),
        MAIL_FROM: "calmnote <calmnote@example.test>",
        SIGN_UP_OPEN: "true",
        // "Ask your notes" needs the embedding service; E2E_EMBED_URL turns it on for the live tests
        ...(process.env.E2E_EMBED_URL
          ? { EMBED_URL: process.env.E2E_EMBED_URL, EMBED_INDEX_DELAY: "1s" }
          : {}),
        ...(gemini
          ? { AI_PROVIDER: "gemini", GEMINI_API_KEY: "e2e-stand-in", GEMINI_BASE_URL: gemini.url }
          : {}),
      },
      // E2E_SERVER_LOG=1 shows the server's log (a warning says why a request failed)
      stdio: ["ignore", process.env.E2E_SERVER_LOG ? "inherit" : "ignore", "inherit"],
    });
    await waitHealthy(url, 60_000);
    const email = "e2e@example.test";
    const password = randomBytes(18).toString("base64url");
    await bootstrap(dbUrl, email, password);
    build({ WEB_API_URL: url, WEB_OUT: "apps/web/dist-e2e-live" });
    const tests = playwright({
      E2E_LIVE: "1",
      E2E_EMAIL: email,
      E2E_PASSWORD: password,
      E2E_MAIL_DIR: mailDir,
    });
    if (tests.status !== 0) fail("the end-to-end tests failed");
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    if (server) server.kill();
    if (gemini) gemini.child.kill();
    if (smtp) smtp.kill();
    await new Promise((r) => setTimeout(r, 500));
    if (dbUrl) {
      try {
        go(["run", "-tags", "e2e", "./cmd/e2edb", "drop", dbUrl]);
      } catch (error) {
        fail(`could not drop the database: ${error instanceof Error ? error.message : ""}`);
      }
    }
    rmSync(exe, { force: true });
    rmSync(attachmentsDir, { recursive: true, force: true });
    rmSync(mailDir, { recursive: true, force: true });
    if (testDb.started) stopTestDb();
  }
}

await main();
