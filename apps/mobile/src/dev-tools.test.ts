import { describe, expect, it } from "vitest";
import { createLargeTestNote } from "./dev-tools";
import { LocalStore } from "./store";
import { openNodeDb } from "./store/node-db";

describe("createLargeTestNote", () => {
  it("writes a searchable note of about 100,000 characters", () => {
    const store = new LocalStore(openNodeDb());
    const id = createLargeTestNote(store);
    const text = store.listNotes({ kind: "all" })[0];
    expect(text?.id).toBe(id);
    expect(store.search("doan 999").map((h) => h.note.id)).toEqual([id]);
    const chars = store.loadBody(id).reduce((n, b) => n + b.length, 0);
    expect(chars).toBeGreaterThan(100_000);
  });
});
