import { describe, expect, it } from "vitest";
import { appendBody } from "./bodies";
import { createFolder } from "./folders";
import { createNote, deleteNote, updateNote } from "./notes";
import { search } from "./search";
import { makeTestStoreContext } from "./test-support";

function setup(fts: boolean) {
  const ctx = makeTestStoreContext(undefined, { fts });
  const top = createFolder(ctx, "Công việc", null);
  const sub = createFolder(ctx, "Họp", top.id);
  const other = createFolder(ctx, "Khác", null);
  const meeting = createNote(ctx, { folderId: sub.id, title: "Tuần 46" });
  appendBody(ctx, meeting.id, new Uint8Array([0, 0]), "Cuộc họp với khách hàng");
  const plan = createNote(ctx, { folderId: other.id, title: "Kế hoạch tuần" });
  const ascii = createNote(ctx, { title: "notes" });
  appendBody(ctx, ascii.id, new Uint8Array([0, 0]), "hop dong da ky");
  const tagged = createNote(ctx, {});
  updateNote(ctx, tagged.id, { tags: ["Ý tưởng"] });
  const binned = createNote(ctx, { title: "họp đã xoá" });
  deleteNote(ctx, binned.id);
  return { ctx, top, sub, other, meeting, plan, ascii, tagged, binned };
}

for (const fts of [true, false]) {
  describe(`search (${fts ? "FTS5" : "fallback"})`, () => {
    it("ignores diacritics and case, both ways", () => {
      const s = setup(fts);
      expect(s.ctx.fts).toBe(fts);
      const hop = search(s.ctx, "hop").map((h) => h.note.id);
      expect(hop).toContain(s.meeting.id);
      expect(hop).toContain(s.ascii.id);
      expect(search(s.ctx, "HỌP").map((h) => h.note.id)).toContain(s.ascii.id);
    });

    it("matches word prefixes, every word must match, and tags count", () => {
      const s = setup(fts);
      expect(search(s.ctx, "ke hoach").map((h) => h.note.id)).toEqual([s.plan.id]);
      expect(search(s.ctx, "ke").map((h) => h.note.id)).toContain(s.plan.id);
      expect(search(s.ctx, "ke khach")).toEqual([]);
      expect(search(s.ctx, "y tuong").map((h) => h.note.id)).toEqual([s.tagged.id]);
    });

    it("never finds a binned note", () => {
      const s = setup(fts);
      expect(search(s.ctx, "xoa")).toEqual([]);
    });

    it("limits to a folder's whole branch or a tag", () => {
      const s = setup(fts);
      expect(search(s.ctx, "hop", { kind: "folder", id: s.top.id }).map((h) => h.note.id)).toEqual([
        s.meeting.id,
      ]);
      expect(search(s.ctx, "hop", { kind: "folder", id: null }).map((h) => h.note.id)).toEqual([
        s.ascii.id,
      ]);
      expect(search(s.ctx, "y", { kind: "tag", tag: "ý tưởng" }).map((h) => h.note.id)).toEqual([
        s.tagged.id,
      ]);
    });

    it("treats query syntax as plain text and never throws", () => {
      const s = setup(fts);
      for (const q of [
        `"ke* (hop) -AND NEAR '`,
        `"`,
        "*",
        "-",
        "(",
        "NEAR",
        "AND",
        "'",
        "",
        "   ",
      ]) {
        expect(() => search(s.ctx, q), q).not.toThrow();
      }
      expect(search(s.ctx, "   ")).toEqual([]);
    });

    it("finds a renamed note by its new title only", () => {
      const s = setup(fts);
      updateNote(s.ctx, s.plan.id, { title: "Ngân sách" });
      expect(search(s.ctx, "hoach")).toEqual([]);
      expect(search(s.ctx, "ngan sach").map((h) => h.note.id)).toEqual([s.plan.id]);
    });
  });
}
