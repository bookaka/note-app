import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { linkTitles } from "./links";
import { openNodeDb } from "./node-db";

function store() {
  let now = 1000;
  return new LocalStore(openNodeDb(), { now: () => now++ });
}

describe("links between notes", () => {
  it("reads the titles written as [[title]], once each", () => {
    expect(
      linkTitles("see [[Plan]] and [[ plan ]] or [[Other note]], not [[]] or [[a\nb]]"),
    ).toEqual(["Plan", "Other note"]);
  });

  it("links to a note by title and lists where it is mentioned", () => {
    const s = store();
    const plan = s.createNote({ title: "Kế hoạch" });
    const a = s.createNote({ title: "Họp" });
    s.appendBody(a.id, new Uint8Array([0]), "Xem [[ke hoach]] và [[Chưa có]]");
    const links = s.noteLinks(a.id);
    expect(links.outgoing).toEqual([
      { title: "ke hoach", id: plan.id },
      { title: "Chưa có", id: null },
    ]);
    expect(s.noteLinks(plan.id).backlinks).toEqual([{ id: a.id, title: "Họp" }]);
    expect(s.noteLinks(a.id).backlinks).toEqual([]);
  });

  it("leaves out deleted and locked notes", () => {
    const s = store();
    const plan = s.createNote({ title: "Plan" });
    const a = s.createNote({ title: "A" });
    const b = s.createNote({ title: "B" });
    s.appendBody(a.id, new Uint8Array([0]), "[[Plan]]");
    s.appendBody(b.id, new Uint8Array([0]), "[[Plan]]");
    s.deleteNote(a.id);
    s.setLocked(b.id, true);
    expect(s.noteLinks(plan.id).backlinks).toEqual([]);
  });
});
