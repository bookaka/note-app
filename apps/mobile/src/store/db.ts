/**
 * The local store's database, as a small synchronous interface. Two adapters implement it with the
 * same SQL: expo-sqlite on the device (expo-db.ts) and node:sqlite in tests (node-db.ts).
 */
export type SqlValue = string | number | null | Uint8Array;

export interface Db {
  /** Runs one or more statements without parameters. */
  exec(sql: string): void;
  /** Runs one statement and reports how many rows it changed. */
  run(sql: string, ...params: SqlValue[]): { changes: number };
  all<T>(sql: string, ...params: SqlValue[]): T[];
  get<T>(sql: string, ...params: SqlValue[]): T | undefined;
  /**
   * Runs fn in a transaction: commits when it returns, rolls back when it throws. A tx inside a tx
   * joins the outer one (the outer one decides).
   */
  tx<T>(fn: () => T): T;
  /** Closes the database. */
  close(): void;
}

/**
 * Turns "begin / commit / rollback" primitives into a Db.tx with nesting: only the outermost call
 * opens and closes the transaction.
 */
export function nestedTx(begin: () => void, commit: () => void, rollback: () => void) {
  let depth = 0;
  return function tx<T>(fn: () => T): T {
    if (depth > 0) {
      depth++;
      try {
        return fn();
      } finally {
        depth--;
      }
    }
    begin();
    depth = 1;
    try {
      const result = fn();
      depth = 0;
      commit();
      return result;
    } catch (error) {
      depth = 0;
      rollback();
      throw error;
    }
  };
}
