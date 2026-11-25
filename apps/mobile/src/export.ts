/**
 * Exporting a note (P11): its body as Markdown (to paste into Zalo, Messenger, mail…) or as HTML
 * (printed to a PDF). Walks the editor's Yjs document directly, so it needs no editor. Attachments
 * live on the server and only their names are exported; att: links become plain text.
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";

type Attrs = Record<string, unknown>;
interface Run {
  text: string;
  attrs: Attrs;
}

function runs(t: Y.XmlText): Run[] {
  return (t.toDelta() as { insert?: unknown; attributes?: Attrs }[]).flatMap((op) =>
    typeof op.insert === "string" ? [{ text: op.insert, attrs: op.attributes ?? {} }] : [],
  );
}

const href = (a: Attrs): string | null => {
  const link = a.link as { href?: unknown } | undefined;
  return typeof link?.href === "string" && !link.href.startsWith("att:") ? link.href : null;
};

// ---------- Markdown ----------

const mdEscape = (s: string) => s.replace(/([\\`*_[\]#<>~|])/g, "\\$1");

function inlineMd(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    return runs(node)
      .map(({ text, attrs }) => {
        if (attrs.code) return "`" + text.replace(/`/g, "") + "`";
        let s = mdEscape(text);
        if (s.trim() === "") return s;
        if (attrs.bold) s = `**${s}**`;
        if (attrs.italic) s = `*${s}*`;
        if (attrs.strike) s = `~~${s}~~`;
        const url = href(attrs);
        if (url) s = `[${s}](${url})`;
        return s;
      })
      .join("");
  }
  if (node.nodeName === "hardBreak") return "  \n";
  if (node.nodeName === "image") return `[${String(node.getAttribute("alt") ?? "image")}]`;
  return node
    .toArray()
    .map((c) => inlineMd(c as Y.XmlElement | Y.XmlText))
    .join("");
}

/** The text of a table cell on one line (a cell may hold several paragraphs). */
function cellText(cell: Y.XmlElement): string {
  return cell
    .toArray()
    .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
    .map((p) => inlineMd(p))
    .join(" ")
    .replace(/\n/g, " ");
}

function blockMd(node: Y.XmlElement, indent: string, out: string[]): void {
  const kids = node.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
  switch (node.nodeName) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.getAttribute("level") ?? 1)));
      out.push(`${"#".repeat(level)} ${inlineMd(node)}`, "");
      return;
    }
    case "paragraph":
      out.push(indent + inlineMd(node), ...(indent ? [] : [""]));
      return;
    case "blockquote": {
      const inner: string[] = [];
      for (const k of kids) blockMd(k, "", inner);
      out.push(...inner.map((l) => (l ? `> ${l}` : ">")), "");
      return;
    }
    case "codeBlock":
      out.push(
        "```",
        node
          .toArray()
          .map((c) => (c instanceof Y.XmlText ? c.toString() : ""))
          .join(""),
        "```",
        "",
      );
      return;
    case "horizontalRule":
      out.push("---", "");
      return;
    case "callout": {
      // a GitHub alert, so another Markdown reader shows it as a note
      const kind = String(node.getAttribute("kind") ?? "note").toUpperCase();
      const inner: string[] = [];
      for (const k of kids) blockMd(k, "", inner);
      while (inner.length > 0 && inner[inner.length - 1] === "") inner.pop();
      out.push(`> [!${kind}]`, ...inner.map((l) => (l ? `> ${l}` : ">")), "");
      return;
    }
    case "details": {
      const [summary, content] = kids;
      out.push("<details>", `<summary>${summary ? inlineMd(summary) : ""}</summary>`, "");
      for (const k of content?.toArray() ?? []) {
        if (k instanceof Y.XmlElement) blockMd(k, "", out);
      }
      out.push("</details>", "");
      return;
    }
    case "table": {
      const rows = kids.map((row) =>
        row
          .toArray()
          .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
          .map((cell) => cellText(cell)),
      );
      if (rows.length === 0) return;
      const width = Math.max(...rows.map((r) => r.length));
      const line = (r: string[]) =>
        `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
      out.push(line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line), "");
      return;
    }
    case "image":
      out.push(`[${String(node.getAttribute("alt") ?? "image")}]`, "");
      return;
    case "bulletList":
    case "orderedList":
    case "taskList": {
      kids.forEach((item, i) => {
        const marker =
          node.nodeName === "orderedList"
            ? `${i + 1}.`
            : node.nodeName === "taskList"
              ? item.getAttribute("checked") === (true as unknown as string) ||
                String(item.getAttribute("checked")) === "true"
                ? "- [x]"
                : "- [ ]"
              : "-";
        const parts = item.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
        parts.forEach((part, j) => {
          if (part.nodeName === "paragraph") {
            out.push(
              `${indent}${j === 0 ? marker + " " : "  ".repeat(1) + " ".repeat(marker.length - 1)}${inlineMd(part)}`,
            );
          } else {
            blockMd(part, indent + "  ", out);
          }
        });
      });
      if (!indent) out.push("");
      return;
    }
    default:
      for (const k of kids) blockMd(k, indent, out);
  }
}

export function toMarkdown(doc: Y.Doc, title: string): string {
  const out: string[] = [];
  if (title.trim()) out.push(`# ${mdEscape(title.trim())}`, "");
  for (const node of doc.getXmlFragment(DOC_FRAGMENT_NAME).toArray()) {
    if (node instanceof Y.XmlElement) blockMd(node, "", out);
  }
  return (
    out
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}

// ---------- HTML (for PDF) ----------

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inlineHtml(node: Y.XmlElement | Y.XmlText): string {
  if (node instanceof Y.XmlText) {
    return runs(node)
      .map(({ text, attrs }) => {
        let s = esc(text);
        if (attrs.code) s = `<code>${s}</code>`;
        if (attrs.bold) s = `<strong>${s}</strong>`;
        if (attrs.italic) s = `<em>${s}</em>`;
        if (attrs.strike) s = `<s>${s}</s>`;
        const url = href(attrs);
        if (url && /^(https?:|mailto:)/i.test(url)) s = `<a href="${esc(url)}">${s}</a>`;
        return s;
      })
      .join("");
  }
  if (node.nodeName === "hardBreak") return "<br>";
  return node
    .toArray()
    .map((c) => inlineHtml(c as Y.XmlElement | Y.XmlText))
    .join("");
}

function blockHtml(node: Y.XmlElement): string {
  const inner = () =>
    node
      .toArray()
      .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
      .map(blockHtml)
      .join("");
  switch (node.nodeName) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.getAttribute("level") ?? 1)));
      return `<h${level}>${inlineHtml(node)}</h${level}>`;
    }
    case "paragraph":
      return `<p>${inlineHtml(node) || "&nbsp;"}</p>`;
    case "blockquote":
      return `<blockquote>${inner()}</blockquote>`;
    case "codeBlock":
      return `<pre>${esc(
        node
          .toArray()
          .map((c) => (c instanceof Y.XmlText ? c.toString() : ""))
          .join(""),
      )}</pre>`;
    case "horizontalRule":
      return "<hr>";
    case "image":
      return `<p class="att">[${esc(String(node.getAttribute("alt") ?? "image"))}]</p>`;
    case "table":
      return `<table>${inner()}</table>`;
    case "tableRow":
      return `<tr>${inner()}</tr>`;
    case "tableHeader":
      return `<th>${inner()}</th>`;
    case "tableCell":
      return `<td>${inner()}</td>`;
    case "callout":
      return `<div class="callout ${esc(String(node.getAttribute("kind") ?? "note"))}">${inner()}</div>`;
    case "details": {
      const [summary, content] = node
        .toArray()
        .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
      const body = (content?.toArray() ?? [])
        .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
        .map(blockHtml)
        .join("");
      return `<details open><summary>${summary ? inlineHtml(summary) : ""}</summary>${body}</details>`;
    }
    case "bulletList":
      return `<ul>${inner()}</ul>`;
    case "orderedList":
      return `<ol>${inner()}</ol>`;
    case "taskList":
      return `<ul class="tasks">${inner()}</ul>`;
    case "listItem":
      return `<li>${inner()}</li>`;
    case "taskItem": {
      const checked = String(node.getAttribute("checked")) === "true";
      return `<li class="${checked ? "done" : ""}"><span class="box">${checked ? "☑" : "☐"}</span>${inner()}</li>`;
    }
    default:
      return inner();
  }
}

export function toHtml(doc: Y.Doc, title: string): string {
  const body = doc
    .getXmlFragment(DOC_FRAGMENT_NAME)
    .toArray()
    .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
    .map(blockHtml)
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font-family:-apple-system,Roboto,"Segoe UI",Arial,sans-serif;line-height:1.5;margin:32px;color:#111}
h1{font-size:24px}pre{background:#f4f4f5;padding:12px;white-space:pre-wrap}
blockquote{border-left:3px solid #ccc;margin:0;padding-left:12px;color:#555}
ul.tasks{list-style:none;padding-left:4px}ul.tasks li p{display:inline;margin:0}
.callout{background:#f4f4f5;border-radius:8px;padding:8px 12px;margin:8px 0}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 8px;text-align:left}th{background:#f4f4f5}
.box{margin-right:6px}li.done{color:#777;text-decoration:line-through}.att{color:#666}
</style></head><body>${title.trim() ? `<h1>${esc(title.trim())}</h1>` : ""}
${body}
</body></html>`;
}

/** A file name for an exported note: the title without characters file systems refuse. */
export function exportFileName(title: string, fallback: string): string {
  const clean = title
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex -- control characters are not allowed in file names
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return clean || fallback;
}
