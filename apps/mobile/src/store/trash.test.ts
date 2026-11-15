import { describe, expect, it } from "vitest";
import { DAY_MS } from "./context";
import { createFolder, deleteFolder, restoreFolder } from "./folders";
import { createNote, deleteNote, getNote } from "./notes";
import { pendingOutbox } from "./outbox";
import { listTrash, purgeExpired } from "./trash";
import { makeTestStoreContext } from "./test-support";

function setup() {
  let t = 1_700_000_000_000;
  const ctx = makeTestStoreContext(() => t);
  const top = createFolder(ctx, "Dự án", null);
  const sub = createFolder(ctx, "Con", top.id);
  createNote(ctx, { folderId: sub.id, title: "in branch" });
  createNote(ctx, { folderId: top.id, title: "also in branch" });
  const lone = createNote(ctx, { title: "lone" });
  deleteNote(ctx, lone.id);
  t += 1000;
  deleteFolder(ctx, top.id);
  return { ctx, top, sub, lone, advance: (ms: number) => (t += ms) };
}

describe("trash", () => {
  it("lists a binned note and a binned branch once each, newest first", () => {
    const s = setup();
    const items = listTrash(s.ctx);
    expect(items.map((i) => [i.kind, i.id, i.label, i.noteCount])).toEqual([
      ["folder", s.top.id, "Dự án", 2],
      ["note", s.lone.id, "lone", 0],
    ]);
    expect(items[0]?.daysLeft).toBe(30);
  });

  it("counts days left, rounding up", () => {
    const s = setup();
    s.advance(29.5 * DAY_MS);
    expect(listTrash(s.ctx)[0]?.daysLeft).toBe(1);
  });

  it("purges only what is past its 30 days, whole branches, with outbox rows", () => {
    const s = setup();
    s.advance(29 * DAY_MS);
    expect(purgeExpired(s.ctx)).toBe(0);
    s.advance(1 * DAY_MS);
    const before = pendingOutbox(s.ctx).length;
    expect(purgeExpired(s.ctx)).toBe(2);
    expect(listTrash(s.ctx)).toEqual([]);
    expect(s.ctx.db.all("SELECT id FROM notes")).toEqual([]);
    expect(s.ctx.db.all("SELECT id FROM folders")).toEqual([]);
    const ops = pendingOutbox(s.ctx)
      .slice(before)
      .map((r) => r.op);
    expect(ops.length).toBe(5); // two folders, two notes of the branch, the lone note
    expect(ops.every((op) => op === "purge")).toBe(true);
  });

  it("never purges what was restored", () => {
    const s = setup();
    restoreFolder(s.ctx, s.top.id);
    s.advance(40 * DAY_MS);
    expect(purgeExpired(s.ctx)).toBe(1);
    expect(listTrash(s.ctx)).toEqual([]);
    expect(getNote(s.ctx, s.lone.id)).toBeUndefined();
    expect(s.ctx.db.all("SELECT id FROM folders")).toHaveLength(2);
  });
});
