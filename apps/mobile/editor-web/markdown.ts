// Markdown in and out of the note body (P14+). The body is a rich-text document (checklists, headings,
// lists, code, quotes, links, images); this turns Markdown text into that document and back, with
// the same schema the editor uses. It runs in the web view (paste, copy as Markdown) and in Node
// (import, export, tests), so no DOM is needed.
import { MarkdownManager } from "@tiptap/markdown";
import type { JSONContent } from "@tiptap/core";
import { baseExtensions } from "./extensions";

let manager: MarkdownManager | null = null;
const get = (): MarkdownManager =>
  (manager ??= new MarkdownManager({ extensions: baseExtensions }));

export function markdownToJson(md: string): JSONContent {
  return get().parse(md);
}

export function jsonToMarkdown(doc: JSONContent): string {
  return get().serialize(doc);
}

/**
 * Whether pasted plain text looks like Markdown rather than ordinary prose, so a paste of "# Plan"
 * or "- [ ] call" becomes a heading or a checklist, while "a - b" or "1. hello" in a sentence stays text.
 */
export function looksLikeMarkdown(text: string): boolean {
  const t = text.replace(/\r\n?/g, "\n");
  if (
    !t.includes("\n") &&
    !/^(#{1,6} |[-*+] |\d+\. |> |```)/.test(t) &&
    !/\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)/.test(t)
  ) {
    return false;
  }
  const block = /^(#{1,6} \S|[-*+] \S|[-*+] \[[ xX]\] |\d+\. \S|> \S|```|---+\s*$|\|.+\|\s*$)/m;
  const inline = /\*\*[^*\n]+\*\*|(?<!\w)`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|~~[^~\n]+~~/;
  return block.test(t) || inline.test(t);
}
