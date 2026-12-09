#!/usr/bin/env node
// Restore drill (US19, R7.AC2): proves that a backup can be restored and that the audit log brings
// it up to date on revokes, purges, removals and invitation use.
//
//   DRILL_ADMIN_URL=postgres://... AUDIT_FILE=path/to/audit.log pnpm db:restore-drill [--file x.dump]
//
// 1. Picks the newest backup in backups/ (or --file) and checks its SHA-256 against its metadata.
// 2. Creates a throwaway database on DRILL_ADMIN_URL (falls back to TEST_DATABASE_ADMIN_URL) and
//    restores the dump into it with pg_restore.
// 3. Builds the server once and runs `api admin migrate` (an older backup is brought to the current
//    schema) and `api admin replay-audit --since <backup time - 5 min>` over AUDIT_FILE.
// 4. Runs the checks of scripts/db-ops-lib.mjs and prints counts, then writes a report next to the
//    backup (backups/drill-<time>.txt).
// 5. Always: drops the throwaway database and removes the binary.
//
// It never touches the source database. Nothing secret is printed.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DRILL_CHECKS,
  DRILL_COUNTS,
  newestBackup,
  parseFlags,
  parseMeta,
  pgTool,
  redactUrl,
  replaySince,
  sha256File,
  withDatabase,
} from "./db-ops-lib.mjs";
import { hasLocalTool, pgInTestDb, stopTestDb, testDatabase } from "./testdb.mjs";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const apiDir = join(root, "apps", "api");
const exe = join(
  tmpdir(),
  `note-api-drill-${process.pid}${process.platform === "win32" ? ".exe" : ""}`,
);
/** @type {string[]} */
const lines = [];

/** @param {string} s */
function say(s) {
  console.log(`restore-drill: ${s}`);
  lines.push(s);
}

/** @param {string} message */
function fail(message) {
  console.error(`restore-drill: FAILED: ${message}`);
  lines.push(`FAILED: ${message}`);
  throw new Error(message);
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ env?: Record<string, string>, input?: string | Buffer, cwd?: string }} [o]
 */
function run(command, args, o = {}) {
  const r = spawnSync(command, args, {
    cwd: o.cwd ?? apiDir,
    env: { ...process.env, ...o.env },
    input: o.input,
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  if (r.error) fail(`${command} could not start: ${r.error.message}`);
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/**
 * Runs a Postgres tool against url: on this PC when it is installed (PG_BIN or PATH), otherwise
 * inside the compose test database container (only when the drill runs on that database).
 * @param {string} tool @param {string[]} args @param {string} url @param {Buffer} [input]
 */
function pg(tool, args, url, input) {
  if (hasLocalTool(pgTool(tool))) {
    return run(pgTool(tool), [...args, `--dbname=${url}`], input ? { input } : {});
  }
  if (!onComposeTestDb) {
    fail(`${tool} is not installed: install the Postgres client tools or set PG_BIN`);
  }
  return pgInTestDb(tool, args, url, input);
}

/** @param {string} url @param {string} sql */
function scalar(url, sql) {
  const r = pg("psql", ["-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql], url);
  if (r.status !== 0) fail(`query failed: ${sql}\n${r.stderr.trim()}`);
  return r.stdout.trim();
}

let flags;
try {
  flags = parseFlags(process.argv.slice(2));
} catch (e) {
  console.error(
    `restore-drill: ${e instanceof Error ? e.message : e}\nusage: node scripts/restore-drill.mjs [--file <x.dump>] [--audit <file>]`,
  );
  process.exit(2);
}

// The server the throwaway database goes on: DRILL_ADMIN_URL, TEST_DATABASE_ADMIN_URL, or the
// compose test database (started here, and removed afterwards when this started it).
let adminUrl = process.env.DRILL_ADMIN_URL || process.env.TEST_DATABASE_ADMIN_URL || "";
let onComposeTestDb = false;
let startedTestDb = false;
if (!adminUrl) {
  try {
    const db = testDatabase();
    adminUrl = db.url;
    onComposeTestDb = true;
    startedTestDb = db.started;
  } catch (e) {
    console.error(`restore-drill: ${e instanceof Error ? e.message : e}`);
    process.exit(2);
  }
}

let backup;
if (flags.file) {
  const metaPath = flags.file.replace(/\.dump$/, ".json");
  const meta = existsSync(metaPath) ? parseMeta(readFileSync(metaPath, "utf8")) : null;
  if (!meta) {
    console.error(`restore-drill: ${metaPath} is missing or not backup metadata`);
    process.exit(2);
  }
  backup = { dump: flags.file, meta };
} else {
  backup = newestBackup(join(root, "backups"));
  if (!backup) {
    console.error("restore-drill: no backup in backups/ (run pnpm db:backup first)");
    process.exit(2);
  }
}
const auditPath = flags.audit ?? process.env.AUDIT_FILE ?? "";

const dbName = `note_drill_${randomBytes(4).toString("hex")}`;
const drillUrl = withDatabase(adminUrl, dbName);
let created = false;
let ok = false;
const started = new Date();
try {
  say(`backup ${backup.dump} (taken at ${backup.meta.taken_at})`);
  if (!existsSync(backup.dump)) fail("the dump file is missing");
  if (sha256File(backup.dump) !== backup.meta.sha256)
    fail("the dump does not match its SHA-256: it is damaged or was changed");
  say("checksum ok");

  scalar(adminUrl, `CREATE DATABASE ${dbName}`);
  created = true;
  say(`throwaway database ${redactUrl(drillUrl)}`);
  // The dump goes on standard input, so the same call works on this PC and in the container.
  const restore = pg(
    "pg_restore",
    ["--no-owner", "--no-acl", "--exit-on-error"],
    drillUrl,
    readFileSync(backup.dump),
  );
  if (restore.status !== 0) fail(`pg_restore failed:\n${restore.stderr.trim()}`);
  say("restored");

  const build = run("go", ["build", "-o", exe, "./cmd/api"]);
  if (build.status !== 0) fail(`the server does not build:\n${build.stderr.trim()}`);
  const migrate = run(exe, ["admin", "migrate"], {
    env: { DATABASE_URL: drillUrl, AUDIT_LOG_PATH: "" },
  });
  if (migrate.status !== 0) fail(`migrate failed:\n${migrate.stderr.trim()}`);
  say("migrations applied");

  let audit = "";
  if (auditPath) {
    if (!existsSync(auditPath)) fail(`the audit file ${auditPath} does not exist`);
    audit = readFileSync(auditPath, "utf8");
  } else {
    say(
      "WARNING: no audit file given (AUDIT_FILE or --audit): nothing after the backup is re-applied",
    );
  }
  const since = replaySince(backup.meta.taken_at);
  const replay = run(exe, ["admin", "replay-audit", "--since", since], {
    env: { DATABASE_URL: drillUrl, AUDIT_LOG_PATH: "" },
    input: audit,
  });
  for (const l of replay.stdout.trim().split(/\r?\n/)) if (l) say(`  ${l}`);
  if (replay.status !== 0) fail(`replay-audit failed:\n${replay.stderr.trim()}`);
  say(`audit replayed from ${since}`);

  for (const [name, sql] of DRILL_COUNTS) say(`${name}: ${scalar(drillUrl, sql)}`);
  let failed = 0;
  for (const check of DRILL_CHECKS) {
    const got = Number(scalar(drillUrl, check.sql));
    const pass = got === check.want;
    if (!pass) failed++;
    say(`${pass ? "PASS" : "FAIL"} ${check.name} (${got})`);
  }
  if (failed > 0) fail(`${failed} check(s) failed`);
  ok = true;
  say("restore drill passed");
} catch (e) {
  if (!(e instanceof Error) || !lines.some((l) => l.startsWith("FAILED"))) {
    console.error(`restore-drill: ${e instanceof Error ? e.message : e}`);
  }
} finally {
  if (created) {
    const drop = pg(
      "psql",
      ["-X", "-q", "-c", `DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`],
      adminUrl,
    );
    say(
      drop.status === 0
        ? "throwaway database dropped"
        : `WARNING: could not drop ${dbName}; drop it by hand`,
    );
  }
  rmSync(exe, { force: true });
  if (startedTestDb) stopTestDb();
  const report = join(
    dirname(backup.dump),
    `drill-${started
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "Z")}.txt`,
  );
  writeFileSync(report, `restore drill ${started.toISOString()}\n${lines.join("\n")}\n`);
  console.log(`restore-drill: report written to ${report}`);
}
process.exit(ok ? 0 : 1);
