import { describe, expect, it } from "vitest";
import { longDate, monthName, relativeDay, shortDate, weekdayShort } from "./format";

describe("task day labels (P14)", () => {
  it("writes dates in both languages", () => {
    expect(longDate("vi", "2026-11-25")).toBe("Thứ Tư, 25 tháng 11");
    expect(longDate("en", "2026-11-25")).toBe("Wednesday, November 25");
    expect(shortDate("vi", "2026-11-05")).toBe("5/11");
    expect(shortDate("en", "2026-11-05")).toBe("11/5");
    expect(weekdayShort("vi", "2026-11-29")).toBe("CN");
    expect(monthName("vi", "2026-12-01")).toBe("Tháng 12");
    expect(monthName("en", "2026-12-01")).toBe("December");
  });

  it("says today, tomorrow and yesterday, else the weekday", () => {
    const today = "2026-11-25";
    expect(relativeDay("vi", today, today)).toBe("Hôm nay");
    expect(relativeDay("en", "2026-11-26", today)).toBe("Tomorrow");
    expect(relativeDay("vi", "2026-11-24", today)).toBe("Hôm qua");
    expect(relativeDay("en", "2026-11-27", today)).toBe("Friday, 11/27");
  });
});
