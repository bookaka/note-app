import { describe, expect, it } from "vitest";
import {
  defaultRemind,
  noTime,
  setDay,
  setEnd,
  setRemind,
  setRepeat,
  setStart,
  type TimeValue,
} from "./edit";
import { validTask } from "./model";

const TODAY = "2026-11-25";
const fits = (v: TimeValue) => validTask({ title: "x", list: "", ...v });

describe("editing when a task happens (P14)", () => {
  it("setting a start gives the task today and the default reminder", () => {
    const v = setStart(noTime, 540, TODAY, 15);
    expect(v).toMatchObject({ day: TODAY, startMin: 540, endMin: null, remindMin: 15 });
    expect(fits(v)).toBe(true);
  });

  it("moving the start keeps the length of the task", () => {
    let v = setStart(noTime, 540, TODAY, null);
    v = setEnd(v, 600);
    v = setStart(v, 840, TODAY, 15);
    expect(v).toMatchObject({ startMin: 840, endMin: 900, remindMin: 15 });
    v = setStart(v, 23 * 60 + 30, TODAY, null);
    expect(v.endMin).toBe(1439);
  });

  it("an end before the start becomes an hour after it, and never goes past midnight", () => {
    let v = setStart(noTime, 600, TODAY, null);
    expect(setEnd(v, 540).endMin).toBe(660);
    v = setStart(noTime, 23 * 60 + 30, TODAY, null);
    expect(setEnd(v, 100).endMin).toBe(1439);
    v = setStart(noTime, 1439, TODAY, null);
    expect(setEnd(v, 100).endMin).toBeNull();
  });

  it("removing the start removes the end and the reminder; removing the day removes everything", () => {
    let v = setEnd(setStart(noTime, 540, TODAY, 5), 600);
    expect(setStart(v, null, TODAY, 5)).toMatchObject({
      day: TODAY,
      startMin: null,
      endMin: null,
      remindMin: null,
    });
    v = setRepeat(v, "daily", TODAY);
    expect(setDay(v, null)).toEqual(noTime);
  });

  it("a reminder and an end need a start; a repeat needs a day", () => {
    expect(setRemind(noTime, 15)).toEqual(noTime);
    expect(setEnd(noTime, 600)).toEqual(noTime);
    expect(setRepeat(noTime, "weekly", TODAY)).toMatchObject({ repeat: "weekly", day: TODAY });
    expect(setRepeat(noTime, "none", TODAY).day).toBeNull();
    const v = setStart(noTime, 540, TODAY, null);
    expect(setRemind(v, 60).remindMin).toBe(60);
    expect(setRemind(v, null).remindMin).toBeNull();
  });

  it("reads the default reminder setting", () => {
    expect(defaultRemind(null)).toBe(15);
    expect(defaultRemind("none")).toBeNull();
    expect(defaultRemind("0")).toBe(0);
    expect(defaultRemind("60")).toBe(60);
    expect(defaultRemind("abc")).toBe(15);
  });
});
