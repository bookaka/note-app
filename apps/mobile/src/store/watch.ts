/**
 * Watching one query of the store: after every write the query runs again, and the callback fires
 * only when its result differs from the last one seen. Screens use this so a write re-renders
 * only the screens whose data changed (typing in a note does not re-render the language hook).
 */
import type { LocalStore } from "./index";

/** Deep equality for query results: plain objects, arrays, strings, numbers, booleans, null. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

export interface QueryWatch<T> {
  /** Records the value the screen shows now (after it read the query itself). */
  seen(value: T): void;
  stop(): void;
}

export function watchQuery<T>(
  store: LocalStore,
  read: (store: LocalStore) => T,
  onChange: () => void,
  /** The query's result now, when the caller has just read it. */
  now: T = read(store),
): QueryWatch<T> {
  let last = now;
  const off = store.subscribe(() => {
    const next = read(store);
    if (sameValue(next, last)) return;
    last = next;
    onChange();
  });
  return {
    seen: (value) => {
      last = value;
    },
    stop: off,
  };
}
