import { describe, expect, it } from "vitest";
import { parseQuickAdd, stripSpans } from "./parse";

// 2026-11-25 is a Wednesday.
const TODAY = "2026-11-25";
const p = (s: string) => parseQuickAdd(s, TODAY);

describe("quick add (P14)", () => {
  it("reads Vietnamese: tomorrow, a time range, a list, priority", () => {
    const r = p("Gọi khách hàng ABC mai 9h-10h #công-việc !");
    expect(r).toMatchObject({
      title: "Gọi khách hàng ABC",
      day: "2026-11-26",
      startMin: 540,
      endMin: 600,
      list: "Công việc",
      priority: true,
      repeat: "none",
    });
    expect(r.spans.map((s) => s.kind).sort()).toEqual(["date", "list", "priority", "time"]);
  });

  it("reads English: tomorrow with am/pm and a range", () => {
    expect(p("call client tomorrow 9-10am")).toMatchObject({
      title: "call client",
      day: "2026-11-26",
      startMin: 540,
      endMin: 600,
    });
    expect(p("lunch today 12:30pm")).toMatchObject({
      title: "lunch",
      day: TODAY,
      startMin: 750,
      endMin: null,
    });
    expect(p("standup 11-1pm")).toMatchObject({ startMin: 11 * 60, endMin: 13 * 60 });
  });

  it("reads times in several forms", () => {
    expect(p("họp 14:30").startMin).toBe(870);
    expect(p("họp 9h30").startMin).toBe(570);
    expect(p("họp 9 giờ 15").startMin).toBe(555);
    expect(p("họp 9h tối").startMin).toBe(21 * 60);
    expect(p("họp 6h chiều").startMin).toBe(18 * 60);
    expect(p("họp 12am").startMin).toBe(0);
    expect(p("họp 9h-10h30")).toMatchObject({ startMin: 540, endMin: 630 });
    expect(p("họp 14:00–15:00")).toMatchObject({ startMin: 840, endMin: 900 });
    expect(p("họp 9h")).toMatchObject({ day: TODAY }); // a time alone means today
  });

  it("does not mistake plain numbers for times", () => {
    expect(p("mua 5 quả trứng")).toMatchObject({
      title: "mua 5 quả trứng",
      startMin: null,
      day: null,
    });
    expect(p("đội 5-6 người")).toMatchObject({ startMin: null, title: "đội 5-6 người" });
    expect(p("phòng 25h")).toMatchObject({ startMin: null });
  });

  it("reads days: weekdays, dates, the day after tomorrow", () => {
    expect(p("nộp báo cáo thứ 6").day).toBe("2026-11-27");
    expect(p("nộp báo cáo thứ sáu").day).toBe("2026-11-27");
    expect(p("nộp báo cáo thu 6").day).toBe("2026-11-27");
    expect(p("nộp báo cáo chủ nhật").day).toBe("2026-11-29");
    expect(p("submit report friday").day).toBe("2026-11-27");
    expect(p("submit report next wednesday").day).toBe("2026-12-02");
    expect(p("thứ 4 họp").day).toBe(TODAY);
    expect(p("khám răng 25/12").day).toBe("2026-12-25");
    expect(p("khám răng 25/12/2027").day).toBe("2027-12-25");
    expect(p("khám răng 10/11").day).toBe("2027-11-10"); // already past this year
    expect(p("đi chơi mốt").day).toBe("2026-11-27");
    expect(p("đi chơi ngày mai").day).toBe("2026-11-26");
    expect(p("hôm nay đi chợ").day).toBe(TODAY);
  });

  it("works without diacritics", () => {
    expect(p("hop nhom ngay mai 9h").day).toBe("2026-11-26");
    expect(p("tap gym moi ngay 6h chieu")).toMatchObject({ repeat: "daily", startMin: 18 * 60 });
  });

  it("reads repeats", () => {
    expect(p("tập gym mỗi ngày 6h")).toMatchObject({ repeat: "daily", day: TODAY, startMin: 360 });
    expect(p("báo cáo mỗi tuần")).toMatchObject({ repeat: "weekly", day: TODAY });
    expect(p("team sync every monday 10am")).toMatchObject({
      repeat: "weekly",
      day: "2026-11-30",
      startMin: 600,
    });
    expect(p("họp mỗi thứ 2")).toMatchObject({ repeat: "weekly", day: "2026-11-30" });
    expect(p("vitamin every morning")).toMatchObject({ repeat: "daily" });
    expect(p("báo cáo mỗi tháng")).toMatchObject({ repeat: "monthly" });
    expect(p("pay rent every month")).toMatchObject({ repeat: "monthly", title: "pay rent" });
    expect(p("tập gym các ngày trong tuần 6h")).toMatchObject({
      repeat: "weekdays",
      startMin: 360,
    });
    expect(p("standup every weekday 9am")).toMatchObject({ repeat: "weekdays", startMin: 540 });
    expect(p("take medicine daily")).toMatchObject({ repeat: "daily", title: "take medicine" });
  });

  it("reads ranges where either half says the part of the day", () => {
    const range = (s: string) => {
      const r = p(s);
      return [r.title, r.startMin, r.endMin];
    };
    expect(range("Meeting 3pm-4pm")).toEqual(["Meeting", 900, 960]);
    expect(range("Meeting 3pm - 4:30pm")).toEqual(["Meeting", 900, 990]);
    expect(range("Standup 9am-10am")).toEqual(["Standup", 540, 600]);
    expect(range("Lunch 11am-1pm")).toEqual(["Lunch", 660, 780]);
    expect(range("Lunch 11am-1")).toEqual(["Lunch", 660, 780]);
    expect(range("Meeting from 3pm to 4pm")).toEqual(["Meeting", 900, 960]);
    expect(range("họp từ 2h chiều đến 4h chiều")).toEqual(["họp", 840, 960]);
    expect(range("họp 9h tới 10h30")).toEqual(["họp", 540, 630]);
    expect(range("review 9-10am")).toEqual(["review", 540, 600]);
    expect(range("review 11-1pm")).toEqual(["review", 660, 780]);
    expect(range("họp 14h-15h30")).toEqual(["họp", 840, 930]);
    // no time in it: a plain number range stays in the title
    expect(range("Read pages 3 to 4")).toEqual(["Read pages 3 to 4", null, null]);
  });

  it("treats Mai as a name unless it clearly means tomorrow", () => {
    expect(p("Gọi chị Mai")).toMatchObject({ title: "Gọi chị Mai", day: null });
    expect(p("gọi chị Mai 9h")).toMatchObject({ title: "gọi chị Mai", day: TODAY, startMin: 540 });
    expect(p("Mai 9h họp")).toMatchObject({ title: "họp", day: "2026-11-26", startMin: 540 });
  });

  it("drops the connecting word and keeps the rest of the title", () => {
    expect(p("gọi khách lúc 9h").title).toBe("gọi khách");
    expect(p("meeting at 3pm").title).toBe("meeting");
    expect(p("   ").title).toBe("");
    expect(p("#cá-nhân đi chợ").list).toBe("Cá nhân");
  });

  it("reports where each part was, so the input can highlight it", () => {
    const r = p("gọi A mai 9h #x");
    const parts = r.spans.map((s) => r.text.slice(s.start, s.end));
    expect(parts.sort()).toEqual(["#x", "9h", "mai"]);
  });
});

describe("taking a chip out of the words", () => {
  it("removes the day and time but keeps the title and list", () => {
    const r = p("gọi A mai 9h #x");
    expect(stripSpans(r, ["date", "time"])).toBe("gọi A #x");
    expect(stripSpans(r, ["list"])).toBe("gọi A mai 9h");
  });
  it("leaves the text alone when nothing matches", () => {
    const r = p("buy milk");
    expect(stripSpans(r, ["date"])).toBe("buy milk");
  });
});
