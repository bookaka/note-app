import { describe, expect, it } from "vitest";
import { filterItems, fold, slashMatch } from "./slash-menu";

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
    expect(filterItems("", "en")).toHaveLength(13);
    expect(filterItems("bang", "vi").map((i) => i.id)).toEqual(["table"]);
    expect(filterItems("toggle", "en").map((i) => i.id)).toEqual(["toggle"]);
    expect(filterItems("zzz", "en")).toEqual([]);
  });
});
