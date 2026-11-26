import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { openNodeDb } from "./node-db";

function store() {
  let now = 1000;
  return new LocalStore(openNodeDb(), { now: () => now++ });
}

describe("colour and icon of notes and folders", () => {
  it("sets, lists and clears a style, and queues it for sync", () => {
    const s = store();
    const n = s.createNote({ title: "a" });
    s.setStyle(n.id, { color: "teal", icon: "📚" });
    expect(s.listStyles()[n.id]).toEqual({ color: "teal", icon: "📚" });
    expect(s.queuedItems(10).find((i) => i.kind === "style")).toMatchObject({
      id: n.id,
      data: { color: "teal", icon: "📚" },
    });
    s.setStyle(n.id, { color: "", icon: "" }); // says nothing: no style
    expect(s.listStyles()[n.id]).toBeUndefined();
  });

  it("takes a style from another device, and ignores one that is not valid", () => {
    const s = store();
    const n = s.createNote({ title: "a" });
    s.applyRemoteItems([
      { kind: "style", id: n.id, data: { color: "red", icon: "" }, deleted: false },
    ]);
    expect(s.listStyles()[n.id]).toEqual({ color: "red", icon: "" });
    s.applyRemoteItems([
      { kind: "style", id: n.id, data: { color: "blue", icon: "x".repeat(9) }, deleted: false },
    ]);
    expect(s.listStyles()[n.id]).toBeUndefined(); // the bad item replaced and then dropped the old one
    s.applyRemoteItems([
      { kind: "style", id: n.id, data: { color: "red", icon: "" }, deleted: false },
    ]);
    s.applyRemoteItems([{ kind: "style", id: n.id, data: null, deleted: true }]);
    expect(s.listStyles()[n.id]).toBeUndefined();
  });

  it("goes away with a purged note", () => {
    const s = store();
    const n = s.createNote({ title: "a" });
    s.setStyle(n.id, { color: "pink", icon: "" });
    s.deleteNote(n.id);
    s.purgeNote(n.id);
    expect(s.listStyles()[n.id]).toBeUndefined();
  });
});
