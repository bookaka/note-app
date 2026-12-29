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

describe("tables, callouts and toggles in Markdown", () => {
  it("reads a table", () => {
    const doc = markdownToJson("| Tên | SL |\n| --- | --- |\n| Sữa | 2 |\n| Trứng | 10 |\n");
    const table = doc.content!.find((n) => n.type === "table")!;
    expect(table.content).toHaveLength(3); // a header row and two rows
    expect(table.content![0]!.content![0]!.type).toBe("tableHeader");
    expect(jsonToMarkdown(doc)).toContain("| Sữa");
  });

  it("reads and writes a callout (GitHub alert)", () => {
    const md = "> [!WARNING]\n> Nhớ **mang** laptop\n";
    const doc = markdownToJson(md);
    const callout = doc.content!.find((n) => n.type === "callout")!;
    expect(callout.attrs?.kind).toBe("warning");
    const out = jsonToMarkdown(doc);
    expect(out).toContain("> [!WARNING]");
    expect(out).toContain("> Nhớ **mang** laptop");
    expect(markdownToJson(out)).toEqual(doc);
    // an ordinary quote stays a quote
    expect(markdownToJson("> chỉ là trích dẫn\n").content![0]!.type).toBe("blockquote");
  });

  it("reads and writes a toggle (HTML details)", () => {
    const md =
      "<details>\n<summary>Chi tiết **nghiên cứu**</summary>\n\nĐoạn một\n\n- a\n- b\n\n</details>\n";
    const doc = markdownToJson(md);
    const toggle = doc.content!.find((n) => n.type === "details")!;
    expect(toggle.content!.map((n) => n.type)).toEqual(["detailsSummary", "detailsContent"]);
    expect(toggle.content![1]!.content!.map((n) => n.type)).toEqual(["paragraph", "bulletList"]);
    const out = jsonToMarkdown(doc);
    expect(out).toContain("<details>");
    expect(out).toContain("<summary>Chi tiết **nghiên cứu**</summary>");
    expect(markdownToJson(out)).toEqual(doc);
  });

  it("reads toggles written with <details><summary> on one line", () => {
    const md =
      "<details><summary>1. Một policy allow s3:* nhưng SCP deny s3:DeleteBucket?</summary>\n\nKhông. SCP thắng.\n\n</details>\n" +
      "<details open><summary>2. Cấp quyền tạm thời?</summary>\n\nDùng IAM role.\n\n</details>\n" +
      "```\n<details><summary>code</summary>\n```\n";
    const doc = markdownToJson(md);
    expect(doc.content!.map((n) => n.type)).toEqual(["details", "details", "codeBlock"]);
    expect(JSON.stringify(doc.content![0])).toContain("SCP deny s3:DeleteBucket?");
    expect(JSON.stringify(doc.content![2])).toContain("<details><summary>code</summary>");
    expect(looksLikeMarkdown(md)).toBe(true);
  });
});
