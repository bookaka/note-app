import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, safeHref } from "./markdown-view";

describe("inline Markdown", () => {
  it("reads marks, code and links", () => {
    expect(parseInline("a **b** *c* ~~d~~ `e` [f](https://x.test)")).toEqual([
      { kind: "text", text: "a " },
      { kind: "bold", children: [{ kind: "text", text: "b" }] },
      { kind: "text", text: " " },
      { kind: "italic", children: [{ kind: "text", text: "c" }] },
      { kind: "text", text: " " },
      { kind: "strike", children: [{ kind: "text", text: "d" }] },
      { kind: "text", text: " " },
      { kind: "code", text: "e" },
      { kind: "text", text: " " },
      { kind: "link", href: "https://x.test", children: [{ kind: "text", text: "f" }] },
    ]);
  });

  it("drops links that are not http, https or mailto, keeping their words", () => {
    expect(safeHref("javascript:alert(1)")).toBe(false);
    expect(safeHref("mailto:a@b.test")).toBe(true);
    const dropped = parseInline("[x](javascript:alert(1))");
    expect(dropped.some((n) => n.kind === "link")).toBe(false);
    expect(dropped[0]).toEqual({ kind: "text", text: "x" });
  });

  it("takes escapes literally and leaves an unclosed mark as text", () => {
    expect(parseInline("2 \\* 3 and **open")).toEqual([{ kind: "text", text: "2 * 3 and **open" }]);
  });

  it("never produces HTML: a tag is just text", () => {
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([
      { kind: "text", text: "<img src=x onerror=alert(1)>" },
    ]);
  });
});

describe("Markdown blocks", () => {
  it("reads headings, paragraphs and rules", () => {
    const b = parseMarkdown("# Title\n\nsome *text*\nmore\n\n---");
    expect(b.map((x) => x.kind)).toEqual(["heading", "paragraph", "rule"]);
    expect(b[0]).toMatchObject({ level: 1 });
  });

  it("reads nested lists and checklists", () => {
    const b = parseMarkdown("- one\n  - inner\n- [x] done\n- [ ] todo\n\n1. a\n2. b");
    expect(b[0]).toMatchObject({ kind: "list", ordered: false });
    const list = b[0] as Extract<(typeof b)[number], { kind: "list" }>;
    expect(list.items).toHaveLength(3);
    expect(list.items[0]!.children.map((c) => c.kind)).toEqual(["paragraph", "list"]);
    expect(list.items[1]!.checked).toBe(true);
    expect(list.items[2]!.checked).toBe(false);
    expect(b[1]).toMatchObject({ kind: "list", ordered: true, start: 1 });
  });

  it("reads fenced code as it is", () => {
    const b = parseMarkdown("```js\nlet a = *1*;\n```");
    expect(b).toEqual([{ kind: "code", language: "js", text: "let a = *1*;" }]);
  });

  it("reads quotes, callouts and toggles", () => {
    const b = parseMarkdown(
      "> quoted\n\n> [!TIP]\n> look\n\n<details>\n<summary>More</summary>\n\nhidden\n\n</details>",
    );
    expect(b[0]).toMatchObject({ kind: "quote", callout: null });
    expect(b[1]).toMatchObject({ kind: "quote", callout: "tip" });
    expect(b[2]).toMatchObject({ kind: "details" });
    const d = b[2] as Extract<(typeof b)[number], { kind: "details" }>;
    expect(d.children.map((c) => c.kind)).toEqual(["paragraph"]);
  });

  it("reads a table", () => {
    const b = parseMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(b).toHaveLength(1);
    const t = b[0] as Extract<(typeof b)[number], { kind: "table" }>;
    expect(t.rows).toHaveLength(2);
    expect(t.rows[1]).toHaveLength(2);
  });

  it("an empty note is no blocks", () => {
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("\n\n")).toEqual([]);
  });

  it("does not recurse without end on a pile of marks or quotes", () => {
    const stars = "*".repeat(40000);
    expect(() => parseInline(stars)).not.toThrow();
    const quotes = ">".repeat(5000) + " deep";
    expect(() => parseMarkdown(quotes)).not.toThrow();
    const nested = parseMarkdown(quotes);
    expect(nested[0]?.kind).toBe("quote");
    const lists = Array.from({ length: 200 }, (_, i) => " ".repeat(i) + "- x").join("\n");
    expect(() => parseMarkdown(lists)).not.toThrow();
  });
});
