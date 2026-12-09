/** Stands in for apps/mobile/src/store/open.ts: the browser opens its store at start (main.tsx). */
import type { LocalStore } from "../../../mobile/src/store";

let shared: LocalStore | null = null;

export function setSharedStore(store: LocalStore): void {
  shared = store;
}

export function sharedStore(): LocalStore {
  if (!shared) throw new Error("the web store is not open yet");
  return shared;
}
