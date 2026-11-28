import { describe, expect, it } from "vitest";
import { findTitles, linkMatch } from "./note-link-menu";
import { SLASH_ITEMS, filterItems, fold, slashMatch, todayText } from "./slash-menu";

describe("slash menu", () => {
  it("finds the typed slash at a line start or after a space only", () => {
    expect(slashMatch("/")).toEqual({ query: "", length: 1 });
    expect(slashMatch("/tieu")).toEqual({ query: "tieu", length: 5 });
    expect(slashMatch("xin chào /h2")).toEqual({ query: "h2", length: 3 });
    expect(slashMatch("a/b")).toBeNull(); // inside a word (a path, a fraction)
    expect(slashMatch("http://x")).toBeNull();
    expect(slashMatch("/tieu de")).toBeNull(); // a space ends it
  });
  it("searches without accents in both languages", () => {
    expect(fold("Tiêu đề")).toBe("tieu de");
    expect(filterItems("tieu", "vi").map((i) => i.id)).toEqual(["h1", "h2", "h3"]);
    expect(filterItems("todo", "en").map((i) => i.id)).toEqual(["todo"]);
    expect(filterItems("việc", "vi").map((i) => i.id)).toEqual(["todo"]);
    expect(filterItems("", "en")).toHaveLength(17);
    expect(filterItems("bang", "vi").map((i) => i.id)).toEqual(["table"]);
    expect(filterItems("toggle", "en").map((i) => i.id)).toEqual(["toggle"]);
    expect(filterItems("zzz", "en")).toEqual([]);
  });
  it("keeps the items in groups: Basic, Lists, Insert", () => {
    const order = SLASH_ITEMS.map((i) => i.id);
    expect(order.slice(0, 6)).toEqual(["text", "h1", "h2", "h3", "quote", "divider"]);
    expect(order.slice(6, 10)).toEqual(["bullets", "numbers", "todo", "toggle"]);
    expect(order.slice(10)).toEqual([
      "code",
      "table",
      "callout",
      "date",
      "notelink",
      "image",
      "camera",
    ]);
  });
  it("writes the date in words in both languages", () => {
    const day = new Date(2026, 10, 27);
    expect(todayText(day, "en")).toBe("Friday, November 27, 2026");
    expect(todayText(day, "vi")).toContain("2026");
  });
});

describe("[[ menu", () => {
  it("opens only after two brackets, and not once they are closed", () => {
    expect(linkMatch("see [[")).toEqual({ query: "", length: 2 });
    expect(linkMatch("see [[qu")).toEqual({ query: "qu", length: 4 });
    expect(linkMatch("[[a b")).toEqual({ query: "a b", length: 5 });
    expect(linkMatch("see [qu")).toBeNull();
    expect(linkMatch("see [[done]]")).toBeNull();
    expect(linkMatch("a [[x]] and [[y")).toEqual({ query: "y", length: 3 });
  });
  it("finds titles without accents or case, those that start with it first, once each", () => {
    const all = ["Kế hoạch tuần", "Họp nhóm", "Ke hoach thang", "Họp khách", "Kế hoạch tuần", ""];
    expect(findTitles("ke hoach", all)).toEqual(["Kế hoạch tuần", "Ke hoach thang"]);
    expect(findTitles("HOP", all)).toEqual(["Họp nhóm", "Họp khách"]);
    expect(findTitles("nhom", all)).toEqual(["Họp nhóm"]);
    expect(findTitles("", all)).toHaveLength(4);
    expect(findTitles("zzz", all)).toEqual([]);
  });
});
