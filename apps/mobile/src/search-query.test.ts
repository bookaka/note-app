import { describe, expect, it } from "vitest";
import {
  hasOperators,
  noResultActions,
  noteMatches,
  parseSearchQuery,
  taskMatches,
  wantsNotes,
  wantsTasks,
} from "./search-query";

describe("search operators", () => {
  it("takes operators out and keeps the words", () => {
    const q = parseSearchQuery("họp nhóm #Work is:pinned tag:Đi");
    expect(q.text).toBe("họp nhóm");
    expect(q.tags).toEqual(["work", "di"]);
    expect(q.pinned).toBe(true);
    expect(q.kind).toBeNull();
  });

  it("knows the kind and the done operators", () => {
    expect(parseSearchQuery("is:task is:open").kind).toBe("task");
    expect(parseSearchQuery("is:open").done).toBe(false);
    expect(parseSearchQuery("is:done").done).toBe(true);
    expect(parseSearchQuery("is:note milk").text).toBe("milk");
  });

  it("drops a lone # and keeps an unknown operator as text", () => {
    expect(parseSearchQuery("# is:what").text).toBe("is:what");
    expect(hasOperators(parseSearchQuery("plain words"))).toBe(false);
    expect(hasOperators(parseSearchQuery("is:pinned"))).toBe(true);
  });

  it("filters notes by tag and pin, ignoring case and accents", () => {
    const q = parseSearchQuery("#công-việc is:pinned");
    expect(noteMatches({ tags: ["Cong-Viec"], pinned: true }, q)).toBe(true);
    expect(noteMatches({ tags: ["Cong-Viec"], pinned: false }, q)).toBe(false);
    expect(noteMatches({ tags: [], pinned: true }, q)).toBe(false);
  });

  it("filters tasks by words, list and done", () => {
    const open = { title: "Gọi khách", list: "work", doneDay: null };
    const done = { ...open, doneDay: "2026-11-26" };
    expect(taskMatches(open, parseSearchQuery("goi"))).toBe(true);
    expect(taskMatches(open, parseSearchQuery("is:done"))).toBe(false);
    expect(taskMatches(done, parseSearchQuery("is:done"))).toBe(true);
    expect(taskMatches(open, parseSearchQuery("#work"))).toBe(true);
    expect(taskMatches(open, parseSearchQuery("#home"))).toBe(false);
  });

  it("says which groups an operator leaves in the result", () => {
    expect(wantsNotes(parseSearchQuery("is:task"))).toBe(false);
    expect(wantsNotes(parseSearchQuery("is:open"))).toBe(false);
    expect(wantsTasks(parseSearchQuery("is:note"))).toBe(false);
    expect(wantsTasks(parseSearchQuery("is:pinned"))).toBe(false);
    expect(wantsNotes(parseSearchQuery("x"))).toBe(true);
    expect(wantsTasks(parseSearchQuery("x"))).toBe(true);
  });

  it("offers what to do when nothing matched", () => {
    expect(noResultActions(parseSearchQuery("milk"))).toEqual(["note", "task"]);
    expect(noResultActions(parseSearchQuery("milk is:pinned"))).toEqual(["clear", "note"]);
    expect(noResultActions(parseSearchQuery("milk is:open"))).toEqual(["clear", "task"]);
    expect(noResultActions(parseSearchQuery("is:pinned"))).toEqual([]);
    expect(noResultActions(parseSearchQuery(""))).toEqual([]);
  });
});

describe("search by day", () => {
  it("reads after: and before: only as whole days, and keeps other text", () => {
    const q = parseSearchQuery("plan after:2026-11-01 before:2026-11-30 after:soon");
    expect(q.after).toBe("2026-11-01");
    expect(q.before).toBe("2026-11-30");
    expect(q.text).toBe("plan after:soon");
    expect(hasOperators(parseSearchQuery("after:2026-11-01"))).toBe(true);
  });

  it("keeps a note edited inside the range, and a task planned inside it", () => {
    const q = parseSearchQuery("after:2026-11-10 before:2026-11-20");
    const at = (iso: string) => new Date(iso + "T12:00:00").getTime();
    const note = { tags: [], pinned: false };
    expect(noteMatches({ ...note, updatedAt: at("2026-11-10") }, q)).toBe(true);
    expect(noteMatches({ ...note, updatedAt: at("2026-11-20") }, q)).toBe(true);
    expect(noteMatches({ ...note, updatedAt: at("2026-11-21") }, q)).toBe(false);
    const task = { title: "x", list: "", doneDay: null };
    expect(taskMatches({ ...task, day: "2026-11-15" }, q)).toBe(true);
    expect(taskMatches({ ...task, day: "2026-11-09" }, q)).toBe(false);
    expect(taskMatches({ ...task, day: null }, q)).toBe(false);
  });

  it("does nothing without a range", () => {
    const q = parseSearchQuery("milk");
    expect(taskMatches({ title: "milk", list: "", doneDay: null, day: null }, q)).toBe(true);
  });
});
