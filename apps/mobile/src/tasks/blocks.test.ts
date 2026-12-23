import { describe, expect, it } from "vitest";
import { blockPatch, clearBlockPatch, dayPatch, layoutBlocks, resizePatch, snap } from "./blocks";
import { validTask } from "./model";

describe("time blocks", () => {
  it("gives an untimed task half an hour from the hour dropped on", () => {
    expect(blockPatch({ startMin: null, endMin: null }, 840)).toEqual({
      startMin: 840,
      endMin: 870,
    });
  });
  it("keeps the length of a task that already had one", () => {
    expect(blockPatch({ startMin: 540, endMin: 600 }, 960)).toEqual({
      startMin: 960,
      endMin: 1020,
    });
  });
  it("moves a task of another day to the day it was dropped on", () => {
    expect(dayPatch({ day: "2026-12-01" }, "2026-12-06")).toEqual({ day: "2026-12-06" });
    expect(dayPatch({ day: "2026-12-06" }, "2026-12-06")).toEqual({});
  });
  it("stays inside the day", () => {
    const p = blockPatch({ startMin: null, endMin: null }, 1400);
    expect(p.endMin).toBeLessThanOrEqual(1439);
    expect(validTask({ title: "x", day: "2026-12-06", list: "", remindMin: null, ...p })).toBe(
      true,
    );
  });
  it("clearing leaves a valid untimed task", () => {
    expect(validTask({ title: "x", day: "2026-12-06", list: "", ...clearBlockPatch })).toBe(true);
  });
  it("snaps to quarter hours", () => {
    expect(snap(851)).toBe(855);
    expect(snap(-20)).toBe(0);
    expect(snap(5000)).toBe(1425);
    expect(blockPatch({ startMin: null, endMin: null }, 842)).toEqual({
      startMin: 840,
      endMin: 870,
    });
  });
  it("resizes by the bottom edge, never shorter than a step", () => {
    expect(resizePatch({ startMin: 540, endMin: 570 }, 631)).toEqual({ endMin: 630 });
    expect(resizePatch({ startMin: 540, endMin: 570 }, 500)).toEqual({ endMin: 555 });
  });
  it("puts overlapping blocks side by side and leaves the rest full width", () => {
    const m = layoutBlocks([
      { id: "a", start: 540, end: 600 },
      { id: "b", start: 570, end: 630 },
      { id: "c", start: 600, end: 660 },
      { id: "d", start: 900, end: 930 },
    ]);
    expect(m.get("a")).toEqual({ col: 0, cols: 2 });
    expect(m.get("b")).toEqual({ col: 1, cols: 2 });
    expect(m.get("c")).toEqual({ col: 0, cols: 2 });
    expect(m.get("d")).toEqual({ col: 0, cols: 1 });
  });
});
