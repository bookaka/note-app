/**
 * The plain text of a note body (for search and list snippets): the text of every text node of the
 * editor's fragment, one line per block, without formatting.
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";

export function plainText(doc: Y.Doc): string {
  const lines: string[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        const delta = child.toDelta() as { insert?: unknown }[];
        lines.push(delta.map((op) => (typeof op.insert === "string" ? op.insert : "")).join(""));
      } else if (child instanceof Y.XmlElement) {
        walk(child);
      }
    }
  };
  walk(doc.getXmlFragment(DOC_FRAGMENT_NAME));
  return lines.join("\n");
}
