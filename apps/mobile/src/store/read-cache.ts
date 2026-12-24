/**
 * The results of the store's list reads, kept until the next write. A list of a thousand rows asks for
 * the styles, the settings or the steps once per row; they are read from the database once. When a read
 * after a write gives the same as before, the earlier object is returned, so comparing it is instant.
 * What is returned is shared: callers copy it before changing it.
 */
import { sameValue } from "./watch";

/** Enough for every list the open screens show; the oldest go first. */
const MAX_ENTRIES = 32;

export class ReadCache {
  /** Goes up with every write. */
  revision = 0;
  /** Goes up with every write but an edit of a note's text. */
  private rest = 0;
  private readonly entries = new Map<string, { revision: number; value: unknown }>();

  /** Something was written: what it can have changed is read again when it is next asked for. */
  expire(what: "all" | "text" = "all"): void {
    this.revision++;
    if (what === "all") this.rest++;
  }

  /** `of`: "rest" for a read that shows nothing of the notes' text, nor of when it was edited. */
  get<T>(key: string, read: () => T, of: "all" | "rest" = "all"): T {
    const revision = of === "all" ? this.revision : this.rest;
    const old = this.entries.get(key);
    if (old?.revision === revision) return old.value as T;
    const next = read();
    const value = old && sameValue(old.value, next) ? (old.value as T) : next;
    this.entries.delete(key); // to the end: the first entries are the ones read longest ago
    this.entries.set(key, { revision, value });
    if (this.entries.size > MAX_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value as string);
    }
    return value;
  }
}
