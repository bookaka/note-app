import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../editor-web/extensions";
import { exportFileName, toHtml, toMarkdown } from "./export";

const schema = getSchema(baseExtensions);
const t = (text: string, marks?: { type: string; attrs?: object }[]) => ({
  type: "text",
  text,
  marks,
});
const doc = prosemirrorJSONToYDoc(
  schema,
  {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [t("Họp tuần")] },
      {
        type: "paragraph",
        content: [
          t("Chào "),
          t("cả nhóm", [{ type: "bold" }]),
          t(", xem "),
          t("tài liệu", [{ type: "link", attrs: { href: "https://example.test/a" } }]),
          t(" và "),
          t("bao-cao.pdf", [{ type: "link", attrs: { href: "att:abc" } }]),
        ],
      },
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [{ type: "paragraph", content: [t("Gửi biên bản")] }],
          },
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [t("Đặt phòng <A>")] }],
          },
        ],
      },
      {
        type: "orderedList",
        content: [{ type: "listItem", content: [{ type: "paragraph", content: [t("Một")] }] }],
      },
    ],
  },
  DOC_FRAGMENT_NAME,
);

describe("export (P11)", () => {
  it("writes Markdown that chat apps and editors understand", () => {
    const md = toMarkdown(doc, "Biên bản");
    expect(md).toContain("# Biên bản");
    expect(md).toContain("## Họp tuần");
    expect(md).toContain("Chào **cả nhóm**, xem [tài liệu](https://example.test/a) và bao-cao.pdf");
    expect(md).toContain("- [x] Gửi biên bản");
    expect(md).toContain("- [ ] Đặt phòng \\<A\\>");
    expect(md).toContain("1. Một");
    expect(md).not.toContain("att:");
  });

  it("writes escaped HTML for the PDF", () => {
    const html = toHtml(doc, "Biên <bản>");
    expect(html).toContain("<title>Biên &lt;bản&gt;</title>");
    expect(html).toContain("<strong>cả nhóm</strong>");
    expect(html).toContain('<a href="https://example.test/a">tài liệu</a>');
    expect(html).toContain("Đặt phòng &lt;A&gt;");
    expect(html).toContain('class="done"');
    expect(html).not.toContain("att:");
  });

  it("makes safe file names", () => {
    expect(exportFileName('Báo cáo: "tuần" 3/11', "note")).toBe("Báo cáo tuần 3 11");
    expect(exportFileName("  ", "note")).toBe("note");
  });
});
