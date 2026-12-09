#!/usr/bin/env node
// Sync end-to-end run: the app's sync engine (Node, real fetch) against the real Go server.
//
// 1. A throwaway database from TEST_DATABASE_ADMIN_URL, or else from the compose test database
//    (scripts/testdb.mjs; started for the run and removed afterwards), via apps/api/cmd/e2edb.
// 2. The server, built once, on a free local port, with a random JWT_SIGNING_KEY made here in memory,
//    migrations on start and MIN_APP_VERSION 0.5.0 (the tests' devices say 1.0.0; one says 0.1.0).
// 3. One account, bootstrapped with a random password piped on stdin.
// 4. The e2e suite (apps/mobile/vitest.e2e.config.ts) with NOTE_E2E_URL, NOTE_E2E_EMAIL and
//    NOTE_E2E_PASSWORD in its environment.
// 5. Always: the server stopped, the database dropped, the binary and the attachment files removed.
//
// Nothing secret is printed or written to the repository.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stopTestDb, testDatabase } from "./testdb.mjs";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const apiDir = join(root, "apps", "api");
const attachmentsDir = join(tmpdir(), `note-api-e2e-attachments-${process.pid}`);
const exe = join(
  tmpdir(),
  `note-api-e2e-${process.pid}${process.platform === "win32" ? ".exe" : ""}`,
);

/** @param {string} message */
function fail(message) {
  console.error(`sync-e2e: ${message}`);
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
      const r = await fetch(`${url}/health`);
      if (r.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("the server did not become healthy");
}

/**
 * @param {string} dbUrl
 * @param {string} email
 * @param {string} password
 * @returns {Promise<void>}
 */
function bootstrap(dbUrl, email, password) {
  return new Promise(
    /** @param {(v?: void) => void} resolve */ (resolve, reject) => {
      const p = spawn(exe, ["admin", "bootstrap", "--email", email], {
        cwd: apiDir,
        env: { ...process.env, DATABASE_URL: dbUrl },
        stdio: ["pipe", "ignore", "pipe"],
      });
      let err = "";
      p.stderr.on("data", (d) => (err += d));
      p.on("exit", (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`bootstrap failed: ${err.trim().split("\n").pop()}`)),
      );
      p.stdin.end(`${password}\n`);
    },
  );
}

async function main() {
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
  try {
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
        MIN_APP_VERSION: "0.5.0",
        LOG_LEVEL: "warn",
        ATTACHMENTS_DIR: attachmentsDir, // a throwaway directory, removed afterwards
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    await waitHealthy(url, 60_000);
    const email = "e2e@example.test";
    const password = randomBytes(18).toString("base64url");
    await bootstrap(dbUrl, email, password);
    const tests = spawnSync(
      "npx",
      ["vitest", "run", "--config", "apps/mobile/vitest.e2e.config.ts", ...process.argv.slice(2)],
      {
        cwd: root,
        env: {
          ...process.env,
          NOTE_E2E_URL: url,
          NOTE_E2E_EMAIL: email,
          NOTE_E2E_PASSWORD: password,
        },
        stdio: "inherit",
        shell: process.platform === "win32",
      },
    );
    if (tests.status !== 0) fail("the e2e suite failed");
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  } finally {
    if (server) server.kill();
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
    if (testDb.started) stopTestDb();
  }
}

await main();
