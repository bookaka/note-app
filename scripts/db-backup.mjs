#!/usr/bin/env node
// Takes a backup of the note database: `pg_dump --format=custom` into backups/ (git-ignored),
// with a small metadata file (when it was taken, size, SHA-256) that the restore drill uses.
//
//   pnpm db:backup                      # the docker compose stack (pg_dump inside the db container)
//   BACKUP_DATABASE_URL=... pnpm db:backup   # any reachable Postgres (pg_dump from PATH or PG_BIN)
//
// The time recorded is taken just BEFORE the dump starts, so every change the dump may have missed
// is after it; the drill replays the audit log from a few minutes earlier still (idempotent steps).
// No password is printed: URLs are shown redacted.
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backupStem, parseFlags, pgTool, redactUrl, sha256File } from "./db-ops-lib.mjs";

const root = join(fileURLToPath(import.meta.url), "..", "..");

/** @param {string} message */
function fail(message) {
  console.error(`db-backup: ${message}`);
  process.exit(1);
}

let flags;
try {
  flags = parseFlags(process.argv.slice(2));
} catch (e) {
  console.error(
    `db-backup: ${e instanceof Error ? e.message : e}\nusage: node scripts/db-backup.mjs [--out <dir>]`,
  );
  process.exit(2);
}
const outDir = flags.out ?? join(root, "backups");
mkdirSync(outDir, { recursive: true });

const takenAt = new Date();
const stem = backupStem(takenAt);
const dumpPath = join(outDir, `${stem}.dump`);
const url = process.env.BACKUP_DATABASE_URL;

/** @type {[string, string[], string | undefined]} */
const [command, args, cwd] = url
  ? [pgTool("pg_dump"), ["--format=custom", "--no-owner", "--no-acl", `--dbname=${url}`], undefined]
  : [
      "docker",
      [
        "compose",
        "exec",
        "-T",
        "db",
        "pg_dump",
        "--format=custom",
        "--no-owner",
        "--no-acl",
        "-U",
        "note",
        "-d",
        "note",
      ],
      join(root, "apps", "api"),
    ];
console.log(`db-backup: dumping ${url ? redactUrl(url) : "the compose database"} to ${dumpPath}`);

const out = createWriteStream(dumpPath);
const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "inherit"] });
child.stdout.pipe(out);
child.on("error", (e) => {
  rmSync(dumpPath, { force: true });
  fail(`${command} could not start (${e.message}); set PG_BIN or use the compose stack`);
});
child.on("close", (code) => {
  out.close(() => {
    if (code !== 0) {
      rmSync(dumpPath, { force: true });
      fail(`pg_dump exited with ${code}; no backup was written`);
    }
    const bytes = statSync(dumpPath).size;
    if (bytes === 0) {
      rmSync(dumpPath, { force: true });
      fail("the dump is empty; no backup was written");
    }
    const meta = {
      taken_at: takenAt.toISOString(),
      bytes,
      sha256: sha256File(dumpPath),
      format: "pg_dump custom",
    };
    writeFileSync(join(outDir, `${stem}.json`), JSON.stringify(meta, null, 2) + "\n");
    console.log(`db-backup: done (${bytes} bytes, taken at ${meta.taken_at})`);
    console.log(
      "db-backup: keep this file somewhere other than the database host, and test it with `pnpm db:restore-drill`.",
    );
  });
});
