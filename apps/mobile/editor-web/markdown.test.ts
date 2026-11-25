import { describe, expect, it } from "vitest";
import { jsonToMarkdown, looksLikeMarkdown, markdownToJson } from "./markdown";

describe("markdown", () => {
  it("reads the usual syntax into blocks", () => {
    const doc = markdownToJson(
      "# Kế hoạch\n\nMột **đậm**, một *nghiêng*, một `mã` và [liên kết](https://a.test).\n\n- một\n- hai\n\n1. x\n2. y\n\n- [ ] việc\n- [x] xong\n\n> trích dẫn\n\n```ts\nconst a = 1;\n```\n\n---\n",
    );
    const types = (doc.content ?? []).map((n) => n.type);
    expect(types).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
      "codeBlock",
      "horizontalRule",
    ]);
    const tasks = doc.content!.find((n) => n.type === "taskList")!.content!;
    expect(tasks.map((t) => t.attrs?.checked)).toEqual([false, true]);
  });

  it("writes them back", () => {
    const md =
      "# Tiêu đề\n\nĐoạn **đậm** và *nghiêng*.\n\n- a\n- b\n\n- [ ] làm\n- [x] xong\n\n> q\n\n```js\nx\n```";
    const out = jsonToMarkdown(markdownToJson(md));
    expect(out).toContain("# Tiêu đề");
    expect(out).toContain("**đậm**");
    expect(out).toContain("- [ ] làm");
    expect(out).toContain("- [x] xong");
    expect(out).toContain("> q");
    expect(out).toContain("```js");
    // and reading what was written gives the same document
    expect(markdownToJson(out)).toEqual(markdownToJson(md));
  });

  it("tells Markdown from prose when pasting", () => {
    expect(looksLikeMarkdown("# Plan\n\n- one\n- two")).toBe(true);
    expect(looksLikeMarkdown("- [ ] gọi khách")).toBe(true);
    expect(looksLikeMarkdown("xem **đây** nhé")).toBe(true);
    expect(looksLikeMarkdown("Họp lúc 9 giờ, mang theo laptop.")).toBe(false);
    expect(looksLikeMarkdown("a - b và 1. c giữa câu")).toBe(false);
    expect(looksLikeMarkdown("")).toBe(false);
  });
});
