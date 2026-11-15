/** The Db adapter for tests: node:sqlite (synchronous), running the same SQL as the device. */
import { DatabaseSync } from "node:sqlite";
import { nestedTx, type Db, type SqlValue } from "./db";

export function openNodeDb(path = ":memory:"): Db {
  const db = new DatabaseSync(path);
  return {
    exec: (sql) => db.exec(sql),
    run: (sql, ...params: SqlValue[]) => ({
      changes: Number(db.prepare(sql).run(...params).changes),
    }),
    all: <T>(sql: string, ...params: SqlValue[]) => db.prepare(sql).all(...params) as T[],
    get: <T>(sql: string, ...params: SqlValue[]) => db.prepare(sql).get(...params) as T | undefined,
    close: () => db.close(),
    tx: nestedTx(
      () => db.exec("BEGIN IMMEDIATE"),
      () => db.exec("COMMIT"),
      () => db.exec("ROLLBACK"),
    ),
  };
}
