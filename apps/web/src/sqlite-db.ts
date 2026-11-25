/**
 * The Db adapter for the browser: SQLite compiled to WebAssembly (@sqlite.org/sqlite-wasm), run
 * in memory so the store keeps its synchronous interface and its SQL. The database is saved as one
 * file image (sqlite3_js_db_export) by `persist`, which the page calls after changes (debounced),
 * and loaded again at start.
 */
import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { nestedTx, type Db, type SqlValue } from "../../mobile/src/store/db";

export interface WebDb extends Db {
  /** The database as a file image, for saving. */
  image(): Uint8Array;
}

export function openWebDb(sqlite3: Sqlite3Static, image?: Uint8Array): WebDb {
  const db = new sqlite3.oo1.DB(":memory:", "c");
  if (image && image.byteLength > 0) {
    const ptr = sqlite3.wasm.allocFromTypedArray(image);
    const rc = sqlite3.capi.sqlite3_deserialize(
      db.pointer!,
      "main",
      ptr,
      image.byteLength,
      image.byteLength,
      sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE,
    );
    if (rc !== 0) throw new Error(`sqlite3_deserialize failed (${rc})`);
  }
  const rows = <T>(sql: string, params: SqlValue[]): T[] =>
    db.exec({
      sql,
      bind: params.length > 0 ? params : undefined,
      rowMode: "object",
      returnValue: "resultRows",
    }) as T[];
  return {
    exec: (sql) => void db.exec(sql),
    run: (sql, ...params: SqlValue[]) => {
      db.exec({ sql, bind: params.length > 0 ? params : undefined });
      return { changes: db.changes() };
    },
    all: <T>(sql: string, ...params: SqlValue[]) => rows<T>(sql, params),
    get: <T>(sql: string, ...params: SqlValue[]) => rows<T>(sql, params)[0],
    close: () => db.close(),
    image: () => sqlite3.capi.sqlite3_js_db_export(db.pointer!),
    tx: nestedTx(
      () => void db.exec("BEGIN IMMEDIATE"),
      () => void db.exec("COMMIT"),
      () => void db.exec("ROLLBACK"),
    ),
  };
}
