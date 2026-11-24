// The throwaway test database for scripts (integration tests, the sync e2e suite, the restore drill).
// TEST_DATABASE_ADMIN_URL wins when it is set; otherwise the compose service "testdb" (profile
// "test", data in memory, 127.0.0.1 only) is started and its URL is returned. Postgres tools
// (psql, pg_restore) run on this PC when they are installed, otherwise inside that container.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
export const apiDir = join(root, "apps", "api");

/**
 * The compose test database's admin URL as seen from this PC.
 * @param {Record<string, string | undefined>} [env]
 */
export function composeTestDbUrl(env = process.env) {
  return `postgres://note@127.0.0.1:${env.TEST_DB_PORT || "55432"}/postgres?sslmode=disable`;
}

/**
 * Runs docker compose with the "test" profile in apps/api.
 * @param {string[]} args
 * @param {{ input?: string | Buffer, quiet?: boolean }} [o]
 */
export function composeTest(args, o = {}) {
  const r = spawnSync("docker", ["compose", "--profile", "test", ...args], {
    cwd: apiDir,
    input: o.input,
    encoding: o.input instanceof Buffer ? undefined : "utf8",
    stdio: o.quiet || o.input !== undefined ? "pipe" : "inherit",
    maxBuffer: 256 << 20,
    // Compose reads POSTGRES_PASSWORD for the dev db service even when only "test" runs.
    env: { POSTGRES_PASSWORD: "unused-by-the-test-profile", ...process.env },
  });
  if (r.error) return { status: 127, stdout: "", stderr: r.error.message };
  return { status: r.status ?? 1, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
}

/** Starts the compose test database (if needed) and waits until it answers. */
export function startTestDb() {
  const r = composeTest(["up", "-d", "--wait", "testdb"], { quiet: true });
  if (r.status !== 0) {
    throw new Error(
      `the compose test database did not start (is Docker running?)\n${r.stderr.trim()}`,
    );
  }
}

/** Stops and removes the compose test database (its data was only in memory). */
export function stopTestDb() {
  composeTest(["rm", "-sf", "testdb"], { quiet: true });
}

/**
 * The admin URL of a throwaway Postgres: TEST_DATABASE_ADMIN_URL, or the compose test database
 * (started here). `started` says whether this call started it (the caller may stop it again).
 */
export function testDatabase(/** @type {Record<string, string | undefined>} */ env = process.env) {
  if (env.TEST_DATABASE_ADMIN_URL)
    return { url: env.TEST_DATABASE_ADMIN_URL, compose: false, started: false };
  const running =
    composeTest(["ps", "--status", "running", "-q", "testdb"], { quiet: true }).stdout.trim() !==
    "";
  if (!running) startTestDb();
  return { url: composeTestDbUrl(env), compose: true, started: !running };
}

/**
 * Whether a Postgres tool can run on this PC (PG_BIN or PATH).
 * @param {string} path
 */
export function hasLocalTool(path) {
  const r = spawnSync(path, ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
}

/**
 * Runs a Postgres tool inside the compose test database container. url is rewritten to the
 * container's own address (the database name and options are kept).
 * @param {string} tool
 * @param {string[]} args arguments without the connection
 * @param {string} url
 * @param {string | Buffer} [input]
 */
export function pgInTestDb(tool, args, url, input) {
  const u = new URL(url);
  const inside = `postgres://note@localhost:5432${u.pathname}${u.search}`;
  const r = composeTest(["exec", "-T", "testdb", tool, `--dbname=${inside}`, ...args], {
    input: input ?? "",
  });
  return r;
}
