import type { Db } from "./db";

/** What every store function needs: the database, the space it works in, a clock and ids. */
export interface StoreContext {
  db: Db;
  /** "guest", or the signed-in account's user id; LocalStore.useSpace switches it. */
  space: string;
  /** Milliseconds since the epoch. */
  now: () => number;
  newId: () => string;
  /** Whether search uses FTS5 (false: LIKE on the folded columns). */
  fts: boolean;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
/** A deleted item can be restored for 30 days. */
export const RESTORE_WINDOW_MS = 30 * DAY_MS;
