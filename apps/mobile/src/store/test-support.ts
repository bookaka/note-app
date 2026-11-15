/** Helpers for the store's tests (never imported by app code). */
import { randomUUID } from "node:crypto";
import type { StoreContext } from "./context";
import type { Db, SqlValue } from "./db";
import { openNodeDb } from "./node-db";
import { SEARCH_PLAIN, migrate } from "./schema";

export function makeTestStoreContext(
  now: () => number = () => 1_700_000_000_000,
  opts: { fts?: boolean; db?: Db } = {},
): StoreContext {
  const db = opts.db ?? openNodeDb();
  let { fts } = migrate(db);
  if (opts.fts === false && fts) {
    db.exec("DROP TABLE search");
    db.exec(SEARCH_PLAIN);
    fts = false;
  }
  return { db, space: "guest", now, newId: () => randomUUID(), fts };
}

/** A Db whose n-th call to run (counting from 1) throws, as a crash between statements would. */
export function faultyDb(inner: Db, failOnRun: number): Db {
  let runs = 0;
  return {
    ...inner,
    run(sql: string, ...params: SqlValue[]) {
      runs++;
      if (runs === failOnRun) throw new Error("injected fault");
      return inner.run(sql, ...params);
    },
  };
}

/** Every row of every table, to compare before and after a failed write. */
export function snapshot(db: Db): string {
  const tables = ["folders", "notes", "note_bodies", "note_text", "outbox", "search"];
  return tables.map((t) => JSON.stringify(db.all(`SELECT * FROM ${t} ORDER BY rowid`))).join("\n");
}

/** A raw note row, for tests of tasks that come before notes.ts. */
export function insertTestNote(
  ctx: StoreContext,
  init: { id?: string; folderId?: string | null; title?: string; deletedAt?: number | null } = {},
): string {
  const id = init.id ?? ctx.newId();
  const t = ctx.now();
  ctx.db.run(
    `INSERT INTO notes (id, space, folder_id, title, tags, version, created_at, updated_at, deleted_at, purge_after)
     VALUES (?, ?, ?, ?, '[]', 0, ?, ?, ?, ?)`,
    id,
    ctx.space,
    init.folderId ?? null,
    init.title ?? "",
    t,
    t,
    init.deletedAt ?? null,
    init.deletedAt == null ? null : init.deletedAt + 30 * 24 * 3600 * 1000,
  );
  return id;
}
