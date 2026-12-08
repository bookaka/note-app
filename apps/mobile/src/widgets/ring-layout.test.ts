import { describe, expect, it } from "vitest";
import { dayLine, listRows, ringLayout } from "./ring-layout";

describe("the Today widget's layout", () => {
  it("draws a 2x2 card compact, 4 cells wide as wide, tall ones as a list", () => {
    expect(ringLayout(160, 160)).toBe("compact");
    expect(ringLayout(110, 110)).toBe("compact");
    expect(ringLayout(320, 160)).toBe("wide");
    expect(ringLayout(160, 320)).toBe("list");
    expect(ringLayout(320, 320)).toBe("list"); // tall wins over wide: the list has room for more
  });
  it("draws an unknown size (a preview) compact", () => {
    expect(ringLayout()).toBe("compact");
    expect(ringLayout(undefined, undefined)).toBe("compact");
  });
  it("fits as many rows as the height allows, one at least, never more than there are", () => {
    expect(listRows(240, 6)).toBe(1);
    expect(listRows(330, 6)).toBe(3);
    expect(listRows(700, 6)).toBe(6);
    expect(listRows(330, 2)).toBe(2);
    expect(listRows(100, 4)).toBe(1);
    expect(listRows(undefined, 6)).toBe(2);
    expect(listRows(330, 0)).toBe(1);
  });
});

describe("the Today widget's date line", () => {
  const tue = new Date(2026, 11, 8, 15, 0).getTime(); // Tuesday 8 December 2026, local time
  it("words the day in the app's language", () => {
    expect(dayLine(tue, "vi")).toBe("Thứ ba · 8/12");
    expect(dayLine(tue, "en")).toBe("Tue · Dec 8");
  });
  it("calls Sunday Chủ nhật", () => {
    expect(dayLine(new Date(2026, 11, 13).getTime(), "vi")).toBe("Chủ nhật · 13/12");
  });
});
