/**
 * A photo of paper, a receipt or a whiteboard, read on the phone (nothing leaves it), becomes a
 * note: the text is tidied into paragraphs, bullets and checkboxes, and the photo stays in the note
 * under it. The tidy-up is plain logic (this file); the reading itself is the system recognizer
 * (ML Kit, see expo-ocr.ts).
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "./note-text";

export type ScanBlock =
  { p: string } | { bullets: string[] } | { todo: { text: string; done: boolean }[] };

const BULLET = /^\s*[•·▪◦●○*\-–—]\s+(.*\S)\s*$/u;
const TODO = /^\s*(?:\[\s?\]|\[[xX✓]\]|[☐□☑☒✓✔])\s*(.*\S)?\s*$/u;
const DONE = /^\s*(?:\[[xX✓]\]|[☑☒✓✔])/u;
const SENTENCE_END = /[.!?:;。…)"”]$/u;

const clean = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[ \t]+/g, " ")
    .trim();

/** Recognizer lines (or one text) into blocks: wrapped lines are joined, bullets and boxes grouped. */
export function scanBlocks(input: string | string[]): ScanBlock[] {
  const lines = (Array.isArray(input) ? input.join("\n") : input)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""));
  const blocks: ScanBlock[] = [];
  let para = "";
  const flush = () => {
    if (para) blocks.push({ p: para });
    para = "";
  };
  for (const raw of lines) {
    const todo = TODO.exec(raw);
    const bullet = todo ? null : BULLET.exec(raw);
    if (todo) {
      flush();
      const last = blocks[blocks.length - 1];
      const item = { text: clean(todo[1] ?? ""), done: DONE.test(raw) };
      if (item.text === "") continue;
      if (last && "todo" in last) last.todo.push(item);
      else blocks.push({ todo: [item] });
    } else if (bullet) {
      flush();
      const last = blocks[blocks.length - 1];
      const text = clean(bullet[1] ?? "");
      if (last && "bullets" in last) last.bullets.push(text);
      else blocks.push({ bullets: [text] });
    } else if (raw.trim() === "") {
      flush();
    } else {
      const line = clean(raw);
      // a line the page wrapped in the middle of a sentence continues the paragraph
      if (para && !SENTENCE_END.test(para) && /^\p{Ll}/u.test(line) && [...para].length > 30) {
        para += ` ${line}`;
      } else {
        flush();
        para = line;
      }
    }
  }
  flush();
  return blocks;
}

const TITLE_MAX = 60;

/** A note's title from what was read: its first line, short; and the blocks left for the body. */
export function scanTitle(blocks: ScanBlock[]): { title: string; rest: ScanBlock[] } {
  const first = blocks[0];
  if (first && "p" in first && blocks.length > 1) {
    const title = [...first.p.replace(/[.:]+$/, "")].slice(0, TITLE_MAX).join("").trim();
    if ([...first.p].length <= TITLE_MAX * 2) return { title, rest: blocks.slice(1) };
  }
  const text =
    first && "p" in first ? first.p : first && "bullets" in first ? first.bullets[0] : "";
  return { title: [...(text ?? "")].slice(0, TITLE_MAX).join("").trim(), rest: blocks };
}

/** Markdown for the editor's "insertMarkdown" (a scan added to a note that is already open). */
export function scanMarkdown(blocks: ScanBlock[]): string {
  return blocks
    .map((b) =>
      "p" in b
        ? b.p
        : "bullets" in b
          ? b.bullets.map((t) => `- ${t}`).join("\n")
          : b.todo.map((t) => `- [${t.done ? "x" : " "}] ${t.text}`).join("\n"),
    )
    .join("\n\n");
}

const paragraph = (text: string): Y.XmlElement => {
  const p = new Y.XmlElement("paragraph");
  if (text) p.insert(0, [new Y.XmlText(text)]);
  return p;
};

/**
 * The body of a new note as a Yjs update, built without the editor (like the templates are): the
 * blocks, then the photo (its stable "att:<id>" source) when there is one.
 */
export function scanBody(
  blocks: ScanBlock[],
  photoId?: string,
): { update: Uint8Array; text: string } {
  const doc = new Y.Doc();
  const nodes: Y.XmlElement[] = [];
  for (const b of blocks) {
    if ("p" in b) {
      nodes.push(paragraph(b.p));
    } else if ("bullets" in b) {
      const list = new Y.XmlElement("bulletList");
      list.insert(
        0,
        b.bullets.map((text) => {
          const item = new Y.XmlElement("listItem");
          item.insert(0, [paragraph(text)]);
          return item;
        }),
      );
      nodes.push(list);
    } else {
      const list = new Y.XmlElement("taskList");
      list.insert(
        0,
        b.todo.map((t) => {
          const item = new Y.XmlElement("taskItem");
          item.setAttribute("checked", t.done as unknown as string);
          item.insert(0, [paragraph(t.text)]);
          return item;
        }),
      );
      nodes.push(list);
    }
  }
  if (photoId) {
    const img = new Y.XmlElement("image");
    img.setAttribute("src", `att:${photoId}`);
    nodes.push(img);
  }
  doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, nodes);
  return { update: Y.encodeStateAsUpdate(doc), text: plainText(doc) };
}
