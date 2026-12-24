import { describe, expect, it } from "vitest";
import { folderChoices, nameMatches, noteChoices } from "./picker";
import { LocalStore } from "./store";
import { openNodeDb } from "./store/node-db";

describe("what the pickers list", () => {
  it("finds names without their accents, by all the words typed", () => {
    expect(nameMatches("da nang", "Du lịch Đà Nẵng")).toBe(true);
    expect(nameMatches("nang du", "Du lịch Đà Nẵng")).toBe(true);
    expect(nameMatches("da lat", "Du lịch Đà Nẵng")).toBe(false);
    expect(nameMatches("  ", "anything")).toBe(true);
  });

  it("lists the folder tree, then the folders that match with where they are", () => {
    const s = new LocalStore(openNodeDb());
    const work = s.createFolder("Công việc", null);
    const plans = s.createFolder("Kế hoạch", work.id);
    const home = s.createFolder("Nhà", null);
    const tree = s.folderTree();
    expect(folderChoices(tree).map((f) => [f.id, f.depth])).toEqual([
      [work.id, 0],
      [plans.id, 1],
      [home.id, 0],
    ]);
    expect(folderChoices(tree, "ke hoach").map((f) => f.path)).toEqual(["Công việc / Kế hoạch"]);
    expect(folderChoices(tree, "", new Set([work.id])).map((f) => f.id)).toEqual([home.id]);
  });

  it("offers recent notes first, and any titled note once something is typed", () => {
    const s = new LocalStore(openNodeDb());
    const open = s.createNote({ title: "Họp tuần" });
    const old = s.createNote({ title: "Biên bản họp" });
    s.createNote({ title: "" });
    const seen = s.createNote({ title: "Mua sắm" });
    s.markOpened(open.id);
    s.markOpened(seen.id);
    expect(noteChoices(s, open.id, "").map((n) => n.id)).toEqual([seen.id]);
    expect(noteChoices(s, open.id, "hop").map((n) => n.id)).toEqual([old.id]);
    s.deleteNote(old.id);
    expect(noteChoices(s, open.id, "hop")).toEqual([]);
  });
});
