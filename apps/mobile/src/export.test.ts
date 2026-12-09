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

  it("writes tables, callouts and toggles in forms other apps read", () => {
    const cell = (type: string, text: string) => ({
      type,
      content: [{ type: "paragraph", content: [t(text)] }],
    });
    const rich = prosemirrorJSONToYDoc(
      schema,
      {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [cell("tableHeader", "Tên"), cell("tableHeader", "SL")],
              },
              {
                type: "tableRow",
                content: [cell("tableCell", "Sữa | tươi"), cell("tableCell", "2")],
              },
            ],
          },
          {
            type: "callout",
            attrs: { kind: "warning" },
            content: [{ type: "paragraph", content: [t("Mang laptop")] }],
          },
          {
            type: "details",
            content: [
              { type: "detailsSummary", content: [t("Chi tiết")] },
              {
                type: "detailsContent",
                content: [{ type: "paragraph", content: [t("Bên trong")] }],
              },
            ],
          },
        ],
      },
      DOC_FRAGMENT_NAME,
    );
    const md = toMarkdown(rich, "");
    expect(md).toContain("| Tên | SL |");
    expect(md).toContain("| --- | --- |");
    expect(md).toContain("| Sữa \\| tươi | 2 |");
    expect(md).toContain("> [!WARNING]\n> Mang laptop");
    expect(md).toContain("<details>\n<summary>Chi tiết</summary>");
    expect(md).toContain("Bên trong");
    const html = toHtml(rich, "");
    expect(html).toContain("<table>");
    expect(html).toContain('<div class="callout warning">');
    expect(html).toContain("<summary>Chi tiết</summary>");
  });

  it("makes safe file names", () => {
    expect(exportFileName('Báo cáo: "tuần" 3/11', "note")).toBe("Báo cáo tuần 3 11");
    expect(exportFileName("  ", "note")).toBe("note");
  });
});
