// Blocks beyond plain text, in the style of Notion (P14+): tables, callouts and toggles.
// Each has a Markdown form so they survive paste, import, export and the Claude integration:
//   table    GitHub tables            | a | b |
//   callout  GitHub alerts            > [!NOTE] / [!TIP] / [!WARNING] / [!CAUTION]
//   toggle   HTML details             <details><summary>Title</summary> ... </details>
import { mergeAttributes, Node, type JSONContent } from "@tiptap/core";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";

export const CALLOUT_KINDS = ["note", "tip", "warning", "caution"] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

export const CALLOUT_ICON: Record<CalloutKind, string> = {
  note: "💡",
  tip: "✅",
  warning: "⚠️",
  caution: "⛔",
};

const isKind = (s: unknown): s is CalloutKind => CALLOUT_KINDS.includes(s as CalloutKind);

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      /** Wraps the current blocks in a callout (or takes them out of one). */
      toggleCallout: (kind?: CalloutKind) => ReturnType;
    };
  }
}

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: "note",
        parseHTML: (el) => {
          const k = el.getAttribute("data-callout");
          return isKind(k) ? k : "note";
        },
        renderHTML: (attrs) => ({ "data-callout": attrs.kind as string }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-callout]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ class: "callout" }, HTMLAttributes), 0];
  },
  addCommands() {
    return {
      toggleCallout:
        (kind = "note") =>
        ({ commands }) =>
          commands.toggleWrap(this.name, { kind }),
    };
  },
  // GitHub alert: "> [!NOTE]" then the lines of the quote.
  markdownTokenizer: {
    name: "callout",
    level: "block",
    start: (src: string) => src.search(/^> \[!(?:NOTE|TIP|WARNING|CAUTION|IMPORTANT)\]/im),
    tokenize(src, _tokens, lexer) {
      const m =
        /^> \[!(NOTE|TIP|WARNING|CAUTION|IMPORTANT)\][ \t]*(?:\n|$)((?:>.*(?:\n|$))*)/i.exec(src);
      if (!m) return undefined;
      const body = (m[2] ?? "").replace(/^> ?/gm, "");
      const word = (m[1] ?? "NOTE").toLowerCase();
      return {
        type: "callout",
        raw: m[0],
        kind: word === "important" ? "note" : word,
        tokens: lexer.blockTokens(body.trim() === "" ? "\u00a0" : body),
      };
    },
  },
  parseMarkdown(token, helpers) {
    const kind = isKind(token.kind) ? token.kind : "note";
    const inner = helpers.parseChildren(token.tokens ?? []);
    return helpers.createNode(
      "callout",
      { kind },
      inner.length > 0 ? inner : [{ type: "paragraph" }],
    );
  },
  renderMarkdown(node: JSONContent, helpers) {
    const kind = isKind(node.attrs?.kind) ? node.attrs.kind : "note";
    const body = helpers.renderChildren(node.content ?? [], "\n\n").trimEnd();
    const quoted = body === "" ? "" : "\n" + body.replace(/^/gm, "> ");
    return `> [!${kind.toUpperCase()}]${quoted}`;
  },
});

/** A toggle: a title line and content that opens and closes. */
export const Toggle = Details.extend({
  markdownTokenizer: {
    name: "details",
    level: "block",
    start: (src: string) => src.search(/^<details>/im),
    tokenize(src, _tokens, lexer) {
      const m =
        /^<details>[ \t]*\n<summary>(.*?)<\/summary>[ \t]*\n?([\s\S]*?)\n?<\/details>[ \t]*(?:\n|$)/i.exec(
          src,
        );
      if (!m) return undefined;
      return {
        type: "details",
        raw: m[0],
        title: (m[1] ?? "").trim(),
        titleTokens: lexer.inlineTokens((m[1] ?? "").trim()),
        tokens: lexer.blockTokens((m[2] ?? "").trim()),
      };
    },
  },
  parseMarkdown(token, helpers) {
    const title = helpers.parseInline(token.titleTokens ?? []);
    const body = helpers.parseChildren(token.tokens ?? []);
    return helpers.createNode("details", { open: false }, [
      helpers.createNode("detailsSummary", {}, title),
      helpers.createNode("detailsContent", {}, body.length > 0 ? body : [{ type: "paragraph" }]),
    ]);
  },
  renderMarkdown(node: JSONContent, helpers) {
    const [summary, content] = node.content ?? [];
    const title = helpers
      .renderChildren(summary?.content ?? [])
      .replace(/\n/g, " ")
      .trim();
    const body = helpers.renderChildren(content?.content ?? [], "\n\n").trim();
    return `<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;
  },
});

export const blockExtensions = [
  Table.configure({ resizable: false }),
  TableRow,
  TableHeader,
  TableCell,
  Callout,
  Toggle.configure({ persist: false }),
  DetailsSummary,
  DetailsContent,
];
