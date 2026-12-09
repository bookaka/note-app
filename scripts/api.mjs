// Cross-platform runner for the Go API commands (there is no `make` on the Windows dev PC).
// Usage: node scripts/api.mjs <fmt-check|vet|test|test-int|test-race|testdb-up|testdb-down|versions|up|down>
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { composeTest, startTestDb, stopTestDb, testDatabase } from "./testdb.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = join(root, "apps", "api");

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, capture?: boolean, env?: Record<string, string> }} [options]
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? apiDir,
    env: { ...process.env, ...options.env },
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) {
    console.error(`${command}: ${result.error.message}`);
    return { status: 127, stdout: "", stderr: "" };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** @type {Record<string, () => number>} */
const commands = {
  "fmt-check": () => {
    const result = run("gofmt", ["-l", "."], { capture: true });
    if (result.status !== 0) return result.status;
    const files = result.stdout.split(/\r?\n/).filter(Boolean);
    if (files.length > 0) {
      console.error(`gofmt: these files need formatting:\n${files.join("\n")}`);
      return 1;
    }
    console.log("gofmt: clean");
    return 0;
  },
  vet: () => run("go", ["vet", "./..."]).status,
  test: () => run("go", ["test", "./..."]).status,
  // Integration tests against TEST_DATABASE_ADMIN_URL, or the compose test database (started for
  // the run and removed afterwards when this started it).
  "test-int": () => {
    const db = testDatabase();
    try {
      return run("go", ["test", "-tags", "integration", "./..."], {
        env: { TEST_DATABASE_ADMIN_URL: db.url },
      }).status;
    } finally {
      if (db.started) stopTestDb();
    }
  },
  // Every Go test with the race detector, in a Linux container next to the test database.
  "test-race": () => {
    const r = composeTest(["run", "--rm", "gotest"]);
    stopTestDb();
    return r.status;
  },
  "testdb-up": () => {
    startTestDb();
    console.log("test database: postgres://note@127.0.0.1:55432/postgres (data in memory)");
    return 0;
  },
  "testdb-down": () => {
    stopTestDb();
    return 0;
  },
  versions: () => {
    let failed = 0;
    /** @type {[string, string[]][]} */
    const probes = [
      ["go", ["version"]],
      ["docker", ["--version"]],
    ];
    for (const [command, args] of probes) {
      const result = run(command, args, { capture: true });
      if (result.status === 0) console.log(result.stdout.trim());
      else {
        console.error(`${command}: not available`);
        failed = 1;
      }
    }
    return failed;
  },
  up: () => {
    ensureLocalEnv();
    return run("docker", ["compose", "up", "--build", "-d"]).status;
  },
  down: () => run("docker", ["compose", "down"]).status,
};

/**
 * The dev stack needs POSTGRES_PASSWORD and JWT_SIGNING_KEY. When neither the shell sets them nor a
 * git-ignored apps/api/.env exists, write one with random values (compose reads it). The file is
 * never read or printed here; delete it to start over (with `pnpm api:down -v` for the database).
 */
function ensureLocalEnv() {
  const file = join(apiDir, ".env");
  if (process.env.POSTGRES_PASSWORD && process.env.JWT_SIGNING_KEY) return;
  if (existsSync(file)) return;
  writeFileSync(
    file,
    [
      "# Local development only, made by scripts/api.mjs. Git-ignored; never commit it.",
      `POSTGRES_PASSWORD=${randomBytes(18).toString("hex")}`,
      `JWT_SIGNING_KEY=${randomBytes(32).toString("base64")}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  console.log("api: wrote apps/api/.env with a random local database password and signing key");
}

const name = process.argv[2];
const command = name ? commands[name] : undefined;
if (!command) {
  console.error(`usage: node scripts/api.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(2);
}
process.exit(command());
