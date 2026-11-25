import { describe, expect, it } from "vitest";
import { openNodeDb } from "./node-db";
import { SCHEMA_VERSION, migrate, migrateTo } from "./schema";

const TABLES = [
  "folders",
  "notes",
  "note_bodies",
  "note_text",
  "outbox",
  "settings",
  "search",
  "sync_state",
  "doc_queue",
  "sync_warnings",
  "remote_parents",
];

function tableNames(db: ReturnType<typeof openNodeDb>): string[] {
  return db
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type IN ('table') ORDER BY name")
    .map((r) => r.name);
}

describe("schema", () => {
  it("migrate creates every table and sets user_version to SCHEMA_VERSION", () => {
    const db = openNodeDb();
    migrate(db);
    const names = tableNames(db);
    for (const t of TABLES) expect(names, t).toContain(t);
    expect(db.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(
      SCHEMA_VERSION,
    );
  });

  it("migrate twice is a no-op", () => {
    const db = openNodeDb();
    migrate(db);
    db.run("INSERT INTO settings (key, value) VALUES ('language', 'vi')");
    migrate(db);
    expect(
      db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'language'")?.value,
    ).toBe("vi");
  });

  it("tx rolls back everything when fn throws", () => {
    const db = openNodeDb();
    migrate(db);
    expect(() =>
      db.tx(() => {
        db.run(
          "INSERT INTO folders (id, space, parent_id, name, version, created_at, updated_at) VALUES ('f1', 'guest', NULL, 'A', 0, 1, 1)",
        );
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(db.all("SELECT id FROM folders")).toEqual([]);
  });

  it("nested tx joins the outer one", () => {
    const db = openNodeDb();
    migrate(db);
    expect(() =>
      db.tx(() => {
        db.tx(() =>
          db.run(
            "INSERT INTO folders (id, space, parent_id, name, version, created_at, updated_at) VALUES ('f1', 'guest', NULL, 'A', 0, 1, 1)",
          ),
        );
        throw new Error("outer fails");
      }),
    ).toThrow("outer fails");
    expect(db.all("SELECT id FROM folders")).toEqual([]);
    expect(db.tx(() => 42)).toBe(42);
  });

  it("foreign keys are enforced", () => {
    const db = openNodeDb();
    migrate(db);
    expect(() =>
      db.run(
        "INSERT INTO notes (id, space, folder_id, title, tags, version, created_at, updated_at) VALUES ('n1', 'guest', 'nope', '', '[]', 0, 1, 1)",
      ),
    ).toThrow();
  });

  it("migrate reports fts true on node:sqlite", () => {
    const db = openNodeDb();
    expect(migrate(db).fts).toBe(true);
    expect(migrate(db).fts).toBe(true);
  });
  it("a v1 database migrates to the current version keeping every row", () => {
    const db = openNodeDb();
    migrateTo(db, 1);
    expect(db.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(1);
    db.run(
      "INSERT INTO folders (id, space, parent_id, name, version, created_at, updated_at) VALUES ('f1', 'guest', NULL, 'A', 0, 1, 1)",
    );
    db.run(
      "INSERT INTO notes (id, space, folder_id, title, tags, version, created_at, updated_at) VALUES ('n1', 'guest', 'f1', 'T', '[]', 0, 1, 1)",
    );
    db.run("INSERT INTO note_bodies (note_id, data) VALUES ('n1', x'01')");
    db.run(
      "INSERT INTO outbox (space, entity, entity_id, op, payload, idempotency_key, created_at) VALUES ('guest', 'note', 'n1', 'create', '{}', 'k1', 1)",
    );
    db.run("INSERT INTO settings (key, value) VALUES ('language', 'en')");
    migrate(db);
    expect(SCHEMA_VERSION).toBe(9);
    expect(db.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(9);
    expect(db.all("SELECT id FROM folders")).toEqual([{ id: "f1" }]);
    // v3 (P4): existing notes are this account's own, not shared with it.
    expect(db.all("SELECT id, folder_id, shared FROM notes")).toEqual([
      { id: "n1", folder_id: "f1", shared: 0 },
    ]);
    expect(db.all("SELECT note_id FROM note_bodies")).toEqual([{ note_id: "n1" }]);
    expect(db.all("SELECT idempotency_key, attempted_at FROM outbox")).toEqual([
      { idempotency_key: "k1", attempted_at: null },
    ]);
    expect(db.get<{ value: string }>("SELECT value FROM settings")?.value).toBe("en");
    const names = tableNames(db);
    for (const t of [
      "sync_state",
      "doc_queue",
      "sync_warnings",
      "attachments",
      "reminders",
      "widget_notes",
      "note_prefs",
      "templates",
      "pins",
      "item_outbox",
      "item_sync",
      "tasks",
    ])
      expect(names, t).toContain(t);
    db.run("INSERT INTO sync_state (space) VALUES ('u1')");
    expect(db.get("SELECT cursor, last_pull_at, last_error FROM sync_state")).toEqual({
      cursor: 0,
      last_pull_at: null,
      last_error: null,
    });
  });
});
