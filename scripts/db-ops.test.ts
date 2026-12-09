import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DRILL_CHECKS,
  backupStem,
  newestBackup,
  parseFlags,
  parseMeta,
  pgTool,
  redactUrl,
  replaySince,
  withDatabase,
} from "./db-ops-lib.mjs";

const sha = "a".repeat(64);
let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe("scripts/db-ops-lib.mjs", () => {
  it("names a backup after its UTC time", () => {
    expect(backupStem(new Date("2026-11-20T03:15:09.123Z"))).toBe("note-20261120T031509Z");
  });

  it("replays from five minutes before the backup started", () => {
    expect(replaySince("2026-11-20T03:15:09.123Z")).toBe("2026-11-20T03:10:09Z");
  });

  it("picks the newest backup by its recorded time and ignores other files", () => {
    dir = mkdtempSync(join(tmpdir(), "db-ops-"));
    const meta = (taken: string) => JSON.stringify({ taken_at: taken, sha256: sha, bytes: 10 });
    writeFileSync(join(dir, "note-20261101T000000Z.json"), meta("2026-11-01T00:00:00Z"));
    writeFileSync(join(dir, "note-20261102T000000Z.json"), meta("2026-11-02T00:00:00Z"));
    writeFileSync(join(dir, "note-20261103T000000Z.json"), "not json");
    writeFileSync(join(dir, "drill-x.txt"), "report");
    const best = newestBackup(dir);
    expect(best?.meta.taken_at).toBe("2026-11-02T00:00:00Z");
    expect(best?.dump).toBe(join(dir, "note-20261102T000000Z.dump"));
    expect(newestBackup(join(dir, "missing"))).toBeNull();
  });

  it("refuses metadata without a time or a checksum", () => {
    expect(
      parseMeta(JSON.stringify({ taken_at: "2026-11-02T00:00:00Z", sha256: sha })),
    ).not.toBeNull();
    expect(parseMeta(JSON.stringify({ taken_at: "yesterday", sha256: sha }))).toBeNull();
    expect(parseMeta(JSON.stringify({ taken_at: "2026-11-02T00:00:00Z", sha256: "x" }))).toBeNull();
    expect(parseMeta("{")).toBeNull();
  });

  it("swaps the database name and never prints a password", () => {
    const url = "postgres://note:s3cret@127.0.0.1:5432/postgres?sslmode=disable";
    expect(withDatabase(url, "note_drill_1")).toBe(
      "postgres://note:s3cret@127.0.0.1:5432/note_drill_1?sslmode=disable",
    );
    expect(redactUrl(url)).not.toContain("s3cret");
    expect(redactUrl("nope")).toBe("<not a URL>");
  });

  it("finds Postgres tools in PG_BIN or on PATH", () => {
    expect(pgTool("pg_dump", {}, "linux")).toBe("pg_dump");
    expect(pgTool("pg_dump", { PG_BIN: "/opt/pg/bin" }, "linux")).toBe(
      join("/opt/pg/bin", "pg_dump"),
    );
    expect(pgTool("psql", { PG_BIN: "C:/pg/bin" }, "win32")).toBe(join("C:/pg/bin", "psql.exe"));
  });

  it("reads --name value flags and rejects anything else", () => {
    expect(parseFlags(["--file", "x.dump", "--audit", "a.log"])).toEqual({
      file: "x.dump",
      audit: "a.log",
    });
    expect(() => parseFlags(["x"])).toThrow();
    expect(() => parseFlags(["--file"])).toThrow();
  });

  it("has checks that each pass on zero", () => {
    for (const c of DRILL_CHECKS) {
      expect(c.want).toBe(0);
      expect(c.sql).toMatch(/^SELECT count\(\*\)/);
    }
  });
});
