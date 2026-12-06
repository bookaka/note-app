import { describe, expect, it } from "vitest";
import { blockPatch, clearBlockPatch } from "./blocks";
import { validTask } from "./model";

describe("time blocks", () => {
  it("gives an untimed task half an hour from the hour dropped on", () => {
    expect(blockPatch({ startMin: null, endMin: null }, 14)).toEqual({
      startMin: 840,
      endMin: 870,
    });
  });
  it("keeps the length of a task that already had one", () => {
    expect(blockPatch({ startMin: 540, endMin: 600 }, 16)).toEqual({
      startMin: 960,
      endMin: 1020,
    });
  });
  it("stays inside the day", () => {
    const p = blockPatch({ startMin: null, endMin: null }, 23);
    expect(p.endMin).toBeLessThanOrEqual(1439);
    expect(validTask({ title: "x", day: "2026-12-06", list: "", remindMin: null, ...p })).toBe(
      true,
    );
  });
  it("clearing leaves a valid untimed task", () => {
    expect(validTask({ title: "x", day: "2026-12-06", list: "", ...clearBlockPatch })).toBe(true);
  });
});
