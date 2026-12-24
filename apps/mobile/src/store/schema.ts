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

export const SCHEMA_VERSION = 17;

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

/** P4: notes shared with this account (someone else owns them). */
const V3 = `ALTER TABLE notes ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;`;

/**
 * P6: attachments of notes. state: 'pending' (kept on this device, not uploaded yet), 'uploaded'
 * (on the server and here), 'remote' (on the server, not downloaded here yet). local_uri is the file
 * on this device (null for 'remote' until it is downloaded).
 */
const V4 = `
CREATE TABLE attachments (
  id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
  name TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL,
  local_uri TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending', 'uploaded', 'remote')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (note_id, id)
);
CREATE INDEX attachments_state ON attachments (space, state, created_at);
-- Whatever path removes a note from this device (purge, revoke, sign-out), its rows go too.
CREATE TRIGGER attachments_note_gone AFTER DELETE ON notes BEGIN
  DELETE FROM attachments WHERE note_id = OLD.id;
END;
`;

/** P10: reminders about notes, on this device only (local notifications). */
const V5 = `
CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
  space TEXT NOT NULL,
  at INTEGER NOT NULL,
  repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekly')),
  created_at INTEGER NOT NULL
);
CREATE INDEX reminders_note ON reminders (note_id);
CREATE TABLE widget_notes (
  note_id TEXT PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
  space TEXT NOT NULL,
  pinned_at INTEGER NOT NULL
);
`;

/**
 * P11: per-device preferences about notes (pinned, last opened, locked behind the phone's biometrics)
 * and the user's own note templates.
 */
const V6 = `
CREATE TABLE note_prefs (
  note_id TEXT PRIMARY KEY REFERENCES notes (id) ON DELETE CASCADE,
  space TEXT NOT NULL,
  pinned_at INTEGER,
  opened_at INTEGER,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1))
);
CREATE INDEX note_prefs_space ON note_prefs (space);
CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  name TEXT NOT NULL,
  body BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
`;

/**
 * P12: reminders, pins and templates follow the person between devices. Reminders and pins may
 * arrive before their note does, so they no longer reference notes (readers join live notes);
 * pins move out of note_prefs into their own table. item_outbox holds the items to send (rev
 * tells a newer change from the one being sent); item_sync holds each space's cursor.
 */
const V7 = `
CREATE TABLE reminders_v7 (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL,
  space TEXT NOT NULL,
  at INTEGER NOT NULL,
  repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekly')),
  created_at INTEGER NOT NULL
);
INSERT INTO reminders_v7 SELECT id, note_id, space, at, repeat, created_at FROM reminders;
DROP TABLE reminders;
ALTER TABLE reminders_v7 RENAME TO reminders;
CREATE INDEX reminders_note ON reminders (note_id);
CREATE TABLE pins (
  space TEXT NOT NULL,
  note_id TEXT NOT NULL,
  pinned_at INTEGER NOT NULL,
  PRIMARY KEY (space, note_id)
);
INSERT INTO pins (space, note_id, pinned_at)
  SELECT space, note_id, pinned_at FROM note_prefs WHERE pinned_at IS NOT NULL;
UPDATE note_prefs SET pinned_at = NULL;
CREATE TABLE item_outbox (
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'pin', 'template')),
  id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (space, kind, id)
);
INSERT INTO item_outbox (space, kind, id, rev)
  SELECT space, 'reminder', id, 1 FROM reminders
  UNION ALL SELECT space, 'pin', note_id, 1 FROM pins
  UNION ALL SELECT space, 'template', id, 1 FROM templates;
CREATE TABLE item_sync (
  space TEXT PRIMARY KEY,
  cursor INTEGER NOT NULL DEFAULT 0
);
-- A note that leaves this device for good (purged, revoked, signed out) takes its reminders and
-- pin here; other devices do the same when they learn of it. Items that arrive later for it are
-- never shown (readers join live notes).
CREATE TRIGGER personal_items_note_gone AFTER DELETE ON notes BEGIN
  DELETE FROM reminders WHERE note_id = OLD.id;
  DELETE FROM pins WHERE note_id = OLD.id;
END;
`;

/** P12: text read from images on this device (OCR), for search. ocr_done: 0 to do, 1 done. */
const V8 = `
ALTER TABLE attachments ADD COLUMN ocr_text TEXT;
ALTER TABLE attachments ADD COLUMN ocr_done INTEGER NOT NULL DEFAULT 0;
`;

/**
 * P14: tasks (things to do with a day, a time range, a reminder, a repeat) and the sync queue
 * accepting them. SQLite cannot change a CHECK, so item_outbox is rebuilt.
 */
const V9 = `
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  title TEXT NOT NULL,
  day TEXT,
  start_min INTEGER,
  end_min INTEGER,
  remind_min INTEGER,
  repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekly')),
  list TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 0 CHECK (priority IN (0, 1)),
  done_day TEXT,
  note_id TEXT,
  item_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tasks_space_day ON tasks (space, day);
CREATE INDEX tasks_item ON tasks (note_id, item_key);
CREATE TABLE item_outbox_v9 (
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'pin', 'template', 'task')),
  id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (space, kind, id)
);
INSERT INTO item_outbox_v9 SELECT space, kind, id, rev FROM item_outbox;
DROP TABLE item_outbox;
ALTER TABLE item_outbox_v9 RENAME TO item_outbox;
`;

/**
 * P14: tasks may repeat on weekdays and monthly. SQLite cannot change a CHECK, so the table is
 * rebuilt (rows are kept).
 */
const V14 = `
CREATE TABLE item_styles (
  space TEXT NOT NULL,
  id TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (space, id)
);
CREATE TABLE item_outbox_v14 (
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'pin', 'template', 'task', 'page', 'style')),
  id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (space, kind, id)
);
INSERT INTO item_outbox_v14 SELECT space, kind, id, rev FROM item_outbox;
DROP TABLE item_outbox;
ALTER TABLE item_outbox_v14 RENAME TO item_outbox;
DROP TRIGGER personal_items_note_gone;
CREATE TRIGGER personal_items_note_gone AFTER DELETE ON notes BEGIN
  DELETE FROM reminders WHERE note_id = OLD.id;
  DELETE FROM pins WHERE note_id = OLD.id;
  DELETE FROM note_parents WHERE note_id = OLD.id;
  DELETE FROM item_styles WHERE id = OLD.id;
END;
`;

/** V13: sub-pages. */
const V13 = `
CREATE TABLE note_parents (
  space TEXT NOT NULL,
  note_id TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  PRIMARY KEY (space, note_id)
);
CREATE INDEX note_parents_parent ON note_parents (space, parent_id);
CREATE TABLE item_outbox_v13 (
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'pin', 'template', 'task', 'page')),
  id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (space, kind, id)
);
INSERT INTO item_outbox_v13 SELECT space, kind, id, rev FROM item_outbox;
DROP TABLE item_outbox;
ALTER TABLE item_outbox_v13 RENAME TO item_outbox;
DROP TRIGGER personal_items_note_gone;
CREATE TRIGGER personal_items_note_gone AFTER DELETE ON notes BEGIN
  DELETE FROM reminders WHERE note_id = OLD.id;
  DELETE FROM pins WHERE note_id = OLD.id;
  DELETE FROM note_parents WHERE note_id = OLD.id;
END;
`;

/**
 * P14: tasks may repeat on weekdays and monthly (V12 adds their manual order). Sub-pages (V13):
 * a note nested under another note, kept per person and synced as items of kind "page".
 */
const V12 = `
ALTER TABLE tasks ADD COLUMN sort_order INTEGER;
`;

const V11 = `
ALTER TABLE tasks ADD COLUMN parent_id TEXT;
CREATE INDEX tasks_parent ON tasks (parent_id);
`;

const V10 = `
CREATE TABLE tasks_v10 (
  id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  title TEXT NOT NULL,
  day TEXT,
  start_min INTEGER,
  end_min INTEGER,
  remind_min INTEGER,
  repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'daily', 'weekdays', 'weekly', 'monthly')),
  list TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 0 CHECK (priority IN (0, 1)),
  done_day TEXT,
  note_id TEXT,
  item_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO tasks_v10 SELECT id, space, title, day, start_min, end_min, remind_min, repeat, list, priority, done_day, note_id, item_key, created_at, updated_at FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_v10 RENAME TO tasks;
CREATE INDEX tasks_space_day ON tasks (space, day);
CREATE INDEX tasks_item ON tasks (note_id, item_key);
`;

/**
 * V15: places for reminders by location, on this device only (never synced, no outbox row): where
 * the person set them, and which task reminds at which place when they arrive or leave.
 */
const V15 = `
CREATE TABLE places (
  id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX places_space ON places (space);
CREATE TABLE task_places (
  task_id TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  place_id TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('arrive', 'leave')),
  fired_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX task_places_place ON task_places (place_id);
`;

/**
 * V16: whether the phone was last known to be inside a place (null = not known yet). Android reports
 * the current state when a region is registered; that is not a trip, so only a change counts.
 */
const V16 = `
ALTER TABLE places ADD COLUMN inside INTEGER;
`;

/**
 * V17: every day a repeating task was completed, one row per task and day (the task itself keeps only
 * the last one). The rows sync as items of kind "done"; `id` is that item's id, made from the task and
 * the day. The last days known so far start the history. The item cursors are dropped, so "done" items
 * an older version of the app read and skipped are read again.
 */
const V17 = `
CREATE TABLE task_done (
  space TEXT NOT NULL,
  id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (space, id)
);
CREATE INDEX task_done_task ON task_done (space, task_id, day);
INSERT OR IGNORE INTO task_done (space, id, task_id, day)
  SELECT space, substr(id, 1, length(id) - 8) || replace(done_day, '-', ''), id, done_day FROM tasks
  WHERE repeat <> 'none' AND done_day IS NOT NULL;
CREATE TABLE item_outbox_v17 (
  space TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reminder', 'pin', 'template', 'task', 'page', 'style', 'done')),
  id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  PRIMARY KEY (space, kind, id)
);
INSERT INTO item_outbox_v17 SELECT space, kind, id, rev FROM item_outbox ORDER BY rowid;
DROP TABLE item_outbox;
ALTER TABLE item_outbox_v17 RENAME TO item_outbox;
DELETE FROM item_sync;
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
  if (version < 3 && target >= 3) {
    db.tx(() => {
      db.exec(V3);
      db.exec("PRAGMA user_version = 3");
    });
  }
  if (version < 4 && target >= 4) {
    db.tx(() => {
      db.exec(V4);
      db.exec("PRAGMA user_version = 4");
    });
  }
  if (version < 5 && target >= 5) {
    db.tx(() => {
      db.exec(V5);
      db.exec("PRAGMA user_version = 5");
    });
  }
  if (version < 6 && target >= 6) {
    db.tx(() => {
      db.exec(V6);
      db.exec("PRAGMA user_version = 6");
    });
  }
  if (version < 7 && target >= 7) {
    db.tx(() => {
      db.exec(V7);
      db.exec("PRAGMA user_version = 7");
    });
  }
  if (version < 8 && target >= 8) {
    db.tx(() => {
      db.exec(V8);
      db.exec("PRAGMA user_version = 8");
    });
  }
  if (version < 9 && target >= 9) {
    db.tx(() => {
      db.exec(V9);
      db.exec("PRAGMA user_version = 9");
    });
  }
  if (version < 10 && target >= 10) {
    db.tx(() => {
      db.exec(V10);
      db.exec("PRAGMA user_version = 10");
    });
  }
  if (version < 11 && target >= 11) {
    db.tx(() => {
      db.exec(V11);
      db.exec("PRAGMA user_version = 11");
    });
  }
  if (version < 12 && target >= 12) {
    db.tx(() => {
      db.exec(V12);
      db.exec("PRAGMA user_version = 12");
    });
  }
  if (version < 13 && target >= 13) {
    db.tx(() => {
      db.exec(V13);
      db.exec("PRAGMA user_version = 13");
    });
  }
  if (version < 14 && target >= 14) {
    db.tx(() => {
      db.exec(V14);
      db.exec("PRAGMA user_version = 14");
    });
  }
  if (version < 15 && target >= 15) {
    db.tx(() => {
      db.exec(V15);
      db.exec("PRAGMA user_version = 15");
    });
  }
  if (version < 16 && target >= 16) {
    db.tx(() => {
      db.exec(V16);
      db.exec("PRAGMA user_version = 16");
    });
  }
  if (version < 17 && target >= 17) {
    db.tx(() => {
      db.exec(V17);
      db.exec("PRAGMA user_version = 17");
    });
  }
  const search = db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'search'");
  return { fts: /fts5/i.test(search?.sql ?? "") };
}
