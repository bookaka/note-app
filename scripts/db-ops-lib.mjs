// Pure helpers shared by scripts/db-backup.mjs and scripts/restore-drill.mjs (tested in
// scripts/db-ops.test.ts). Nothing here touches the network, a database or a secret.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** How far before the backup's start the replay begins (every replay step is idempotent). */
export const REPLAY_MARGIN_MS = 5 * 60 * 1000;

/**
 * File stem of a backup taken at `date`: note-20261120T031500Z.
 * @param {Date} date
 */
export function backupStem(date) {
  const iso = date.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `note-${iso.replace(/[-:]/g, "")}`;
}

/**
 * SHA-256 of a file, hex.
 * @param {string} path
 */
export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * The newest backup in `dir`: the `.dump` whose metadata (`.json` next to it) has the latest
 * taken_at. Returns null when there is none.
 * @param {string} dir
 * @returns {{ dump: string, meta: { taken_at: string, sha256: string, bytes: number } } | null}
 */
export function newestBackup(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  let best = null;
  for (const name of names) {
    if (!/^note-\d{8}T\d{6}Z\.json$/.test(name)) continue;
    const meta = parseMeta(readFileSync(join(dir, name), "utf8"));
    if (!meta) continue;
    const dump = join(dir, name.replace(/\.json$/, ".dump"));
    if (!best || Date.parse(meta.taken_at) > Date.parse(best.meta.taken_at)) best = { dump, meta };
  }
  return best;
}

/**
 * Parses backup metadata; null when it is not ours.
 * @param {string} text
 * @returns {{ taken_at: string, sha256: string, bytes: number } | null}
 */
export function parseMeta(text) {
  try {
    const m = JSON.parse(text);
    if (
      typeof m?.taken_at !== "string" ||
      !Number.isFinite(Date.parse(m.taken_at)) ||
      typeof m.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(m.sha256)
    ) {
      return null;
    }
    return { taken_at: m.taken_at, sha256: m.sha256, bytes: Number(m.bytes) || 0 };
  } catch {
    return null;
  }
}

/**
 * The --since of the replay: the backup's start minus the margin, RFC 3339 UTC.
 * @param {string} takenAt
 */
export function replaySince(takenAt) {
  return new Date(Date.parse(takenAt) - REPLAY_MARGIN_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * A Postgres URL with another database name (credentials and options kept).
 * @param {string} url
 * @param {string} name
 */
export function withDatabase(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/**
 * A URL safe to print: the password is replaced.
 * @param {string} url
 */
export function redactUrl(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "<not a URL>";
  }
}

/**
 * A Postgres tool's path: PG_BIN/<tool>[.exe] when PG_BIN is set, else the bare name (PATH).
 * @param {string} tool
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [platform]
 */
export function pgTool(tool, env = process.env, platform = process.platform) {
  const bin = env.PG_BIN;
  if (!bin) return tool;
  return join(bin, platform === "win32" ? `${tool}.exe` : tool);
}

/**
 * Simple command-line flags: --name value.
 * @param {string[]} argv
 */
export function parseFlags(argv) {
  /** @type {Record<string, string>} */
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${a} needs a value`);
    out[a.slice(2)] = value;
    i++;
  }
  return out;
}

/**
 * Checks of a restored and replayed database, as SQL returning one number each, with the value
 * that passes. Kept here so the list is visible and tested.
 */
export const DRILL_CHECKS = [
  {
    name: "every team has an owner",
    sql: "SELECT count(*) FROM teams t WHERE NOT EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.role = 'owner')",
    want: 0,
  },
  {
    name: "no session is still open after the restore",
    sql: "SELECT count(*) FROM sessions WHERE revoked_at IS NULL",
    want: 0,
  },
  {
    name: "purged notes hold no text",
    sql: "SELECT count(*) FROM notes WHERE purged_at IS NOT NULL AND (title <> '' OR EXISTS (SELECT 1 FROM yjs_updates u WHERE u.note_id = notes.id))",
    want: 0,
  },
  {
    name: "no used or revoked invitation is usable",
    sql: "SELECT count(*) FROM invitations WHERE used_at IS NOT NULL AND revoked_at IS NOT NULL",
    want: 0,
  },
];

/** Counts shown in the drill report. @type {[string, string][]} */
export const DRILL_COUNTS = [
  ["accounts", "SELECT count(*) FROM users WHERE disabled_at IS NULL"],
  ["notes", "SELECT count(*) FROM notes WHERE purged_at IS NULL"],
  ["folders", "SELECT count(*) FROM folders WHERE purged_at IS NULL"],
  ["teams", "SELECT count(*) FROM teams"],
  ["memberships", "SELECT count(*) FROM team_members"],
  ["migration version", "SELECT max(version_id) FROM goose_db_version WHERE is_applied"],
];
