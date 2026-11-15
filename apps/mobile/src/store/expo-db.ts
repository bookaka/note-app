/** The Db adapter on the device: expo-sqlite's synchronous API (works in Expo Go). */
import { openDatabaseSync } from "expo-sqlite";
import { nestedTx, type Db, type SqlValue } from "./db";

export function openExpoDb(name = "notes.db"): Db {
  const db = openDatabaseSync(name);
  return {
    exec: (sql) => db.execSync(sql),
    run: (sql, ...params: SqlValue[]) => ({ changes: db.runSync(sql, params).changes }),
    all: <T>(sql: string, ...params: SqlValue[]) => db.getAllSync<T>(sql, params),
    get: <T>(sql: string, ...params: SqlValue[]) => db.getFirstSync<T>(sql, params) ?? undefined,
    close: () => db.closeSync(),
    tx: nestedTx(
      () => db.execSync("BEGIN IMMEDIATE"),
      () => db.execSync("COMMIT"),
      () => db.execSync("ROLLBACK"),
    ),
  };
}
