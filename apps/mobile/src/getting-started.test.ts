import { describe, expect, it } from "vitest";
import { gettingStarted } from "./getting-started";

const none = { tasks: [], noteCount: 0, signedIn: false, dismissed: null };

describe("getting started", () => {
  it("starts with nothing done and shows the card", () => {
    const p = gettingStarted(none);
    expect(p.doneCount).toBe(0);
    expect(p.show).toBe(true);
    expect(p.steps.map((s) => s.id)).toEqual(["task", "tick", "note", "sync"]);
  });

  it("ticks each step by what was really done", () => {
    const p = gettingStarted({
      ...none,
      tasks: [{ doneDay: null, parentId: null }],
      noteCount: 1,
    });
    expect(p.steps.map((s) => s.done)).toEqual([true, false, true, false]);
    expect(p.doneCount).toBe(2);
    const ticked = gettingStarted({ ...none, tasks: [{ doneDay: "2026-11-26", parentId: null }] });
    expect(ticked.steps[1]!.done).toBe(true);
  });

  it("a step of a task does not count as a task", () => {
    expect(
      gettingStarted({ ...none, tasks: [{ doneDay: null, parentId: "x" }] }).steps[0]!.done,
    ).toBe(false);
  });

  it("goes away when everything is done or when it was dismissed", () => {
    const all = gettingStarted({
      tasks: [{ doneDay: "2026-11-26", parentId: null }],
      noteCount: 2,
      signedIn: true,
      dismissed: null,
    });
    expect(all.doneCount).toBe(4);
    expect(all.show).toBe(false);
    expect(gettingStarted({ ...none, dismissed: "done" }).show).toBe(false);
  });
});
