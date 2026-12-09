/**
 * Markdown (from another app's export) as the body of a new note, built without the editor like the
 * templates and the scan are. Headings, bullet, numbered and checkbox lists and paragraphs are kept;
 * inline marks are not: bold, italic and code come over as plain words, a link as "text (address)"
 * and a picture is dropped (a picture the export holds is counted as skipped by the converter).
 */
import { DOC_FRAGMENT_NAME } from "@note/shared";
import * as Y from "yjs";
import { plainText } from "../note-text";

const plain = (s: string): string =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, t: string, u: string) =>
      t === u ? t : `${t} (${u})`,
    )
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,;:!?])/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1")
    .replace(/[ \t]+/g, " ")
    .trim();

const paragraph = (text: string): Y.XmlElement => {
  const p = new Y.XmlElement("paragraph");
  if (text) p.insert(0, [new Y.XmlText(text)]);
  return p;
};

type Item = { text: string; checked?: boolean };

export function markdownBody(markdown: string): { update: Uint8Array; text: string } {
  const doc = new Y.Doc();
  const nodes: Y.XmlElement[] = [];
  let para: string[] = [];
  let list: { kind: "bulletList" | "orderedList" | "taskList"; items: Item[] } | null = null;
  const flushPara = () => {
    if (para.length) nodes.push(paragraph(plain(para.join(" "))));
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const el = new Y.XmlElement(list.kind);
    el.insert(
      0,
      list.items.map((it) => {
        const item = new Y.XmlElement(list!.kind === "taskList" ? "taskItem" : "listItem");
        if (list!.kind === "taskList")
          item.setAttribute("checked", !!it.checked as unknown as string);
        item.insert(0, [paragraph(it.text)]);
        return item;
      }),
    );
    nodes.push(el);
    list = null;
  };
  const addItem = (kind: NonNullable<typeof list>["kind"], item: Item) => {
    flushPara();
    if (list && list.kind !== kind) flushList();
    if (!list) list = { kind, items: [] };
    list.items.push(item);
  };
  let fenced = false;
  for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      flushPara();
      flushList();
      continue;
    }
    if (fenced) {
      if (line.trim()) nodes.push(paragraph(line.trim()));
      continue;
    }
    let m: RegExpExecArray | null;
    if (line.trim() === "") {
      flushPara();
      flushList();
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flushPara();
      flushList();
      const h = new Y.XmlElement("heading");
      h.setAttribute("level", Math.min(m[1]!.length, 3) as unknown as string);
      h.insert(0, [new Y.XmlText(plain(m[2]!))]);
      nodes.push(h);
    } else if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line))) {
      addItem("taskList", { text: plain(m[2]!), checked: m[1] !== " " });
    } else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {
      addItem("bulletList", { text: plain(m[1]!) });
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      addItem("orderedList", { text: plain(m[1]!) });
    } else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.replace(/^\s*>\s?/, ""));
    }
  }
  flushPara();
  flushList();
  doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, nodes);
  return { update: Y.encodeStateAsUpdate(doc), text: plainText(doc) };
}
