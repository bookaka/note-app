/**
 * The local schema (sync-ready, see docs/vibebuild/p2-local-notes/design.md). Migrations only add;
 * an applied version is never edited. Times are milliseconds since the epoch (UTC).
 *
 * Every row belongs to a space ("guest" in P2; one per signed-in account from P3a-app). `version`
 * is 0 until the server assigns one. `deleted_with` is the id of the folder whose deletion trashed
 * the row (null when it was deleted on its own), so restoring a folder brings back exactly its
 * branch.
 */
import type { Db } from "./db";

export const SCHEMA_VERSION = 2;

const V1 = `
CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  parent_id TEXT REFERENCES folders (id),
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  purge_after INTEGER,
  deleted_with TEXT
);
CREATE INDEX folders_parent ON folders (space, parent_id);

CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  folder_id TEXT REFERENCES folders (id),
  title TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  purge_after INTEGER,
  deleted_with TEXT
);
CREATE INDEX notes_folder ON notes (space, folder_id, updated_at);
CREATE INDEX notes_updated ON notes (space, updated_at);

CREATE TABLE note_bodies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
  data BLOB NOT NULL,
  pending INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX note_bodies_note ON note_bodies (note_id, id);

CREATE TABLE note_text (
  note_id TEXT PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
  text TEXT NOT NULL
);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  space TEXT NOT NULL,
  entity TEXT NOT NULL CHECK (entity IN ('note', 'folder')),
  entity_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('create', 'update', 'move', 'delete', 'restore', 'purge')),
  payload TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/**
 * v2 (P3a-app, sync): when an outbox row was last sent (null: never), the sync cursor of each
 * space, the notes whose body must still be fetched (kept across a kill), the warnings a sync
 * pass leaves for the user, and the folder a note or folder from the server is in while that
 * folder has not arrived yet (the row shows at the top level until it does).
 */
const V2 = `
ALTER TABLE outbox ADD COLUMN attempted_at INTEGER;

CREATE TABLE sync_state (
  space TEXT PRIMARY KEY,
  cursor INTEGER NOT NULL DEFAULT 0,
  last_pull_at INTEGER,
  last_error TEXT
);

CREATE TABLE doc_queue (
  note_id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  queued_at INTEGER NOT NULL
);

CREATE TABLE sync_warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  space TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  code TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX sync_warnings_space ON sync_warnings (space, id);

CREATE TABLE remote_parents (
  entity TEXT NOT NULL CHECK (entity IN ('note', 'folder')),
  id TEXT NOT NULL,
  space TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  PRIMARY KEY (entity, id)
);
CREATE INDEX remote_parents_parent ON remote_parents (parent_id);
`;

const SEARCH_FTS = `CREATE VIRTUAL TABLE search USING fts5 (note_id UNINDEXED, title, body, tags, tokenize = 'unicode61')`;
export const SEARCH_PLAIN = `CREATE TABLE search (note_id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, tags TEXT NOT NULL)`;

/** Brings the database to SCHEMA_VERSION and reports whether search uses FTS5. */
export function migrate(db: Db): { fts: boolean } {
  return migrateTo(db, SCHEMA_VERSION);
}

/** Brings the database up to `target` (tests use it to build an older database). */
export function migrateTo(db: Db, target: number): { fts: boolean } {
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  const version = db.get<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0;
  if (version < 1 && target >= 1) {
    db.tx(() => {
      db.exec(V1);
      try {
        db.exec(SEARCH_FTS);
      } catch {
        db.exec(SEARCH_PLAIN); // this SQLite has no FTS5: search falls back to LIKE
      }
      db.exec("PRAGMA user_version = 1");
    });
  }
  if (version < 2 && target >= 2) {
    db.tx(() => {
      db.exec(V2);
      db.exec("PRAGMA user_version = 2");
    });
  }
  const search = db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'search'");
  return { fts: /fts5/i.test(search?.sql ?? "") };
}
