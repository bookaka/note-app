/**
 * Note templates (P11): a few built-in ones in the app's language, plus the user's own (saved from
 * a note). A new note from a template gets a fresh copy of the template's body (new Yjs items, so
 * nothing ties the note to the template or to other notes made from it), stored and synced like
 * typing.
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "./note-text";
import { replaceWithVersion } from "./versions";

type Block = { h: string } | { p: string } | { todo: string[] } | { bullets: string[] };

export type BuiltinTemplate = "meeting" | "weekly" | "trip";
export const BUILTIN_TEMPLATES: BuiltinTemplate[] = ["meeting", "weekly", "trip"];

const CONTENT: Record<"vi" | "en", Record<BuiltinTemplate, Block[]>> = {
  vi: {
    meeting: [
      { h: "Thông tin" },
      { bullets: ["Ngày:", "Người tham dự:", "Chủ trì:"] },
      { h: "Nội dung" },
      { p: "" },
      { h: "Quyết định" },
      { bullets: [""] },
      { h: "Việc cần làm" },
      { todo: ["", ""] },
    ],
    weekly: [
      { h: "Đã làm tuần này" },
      { bullets: [""] },
      { h: "Kế hoạch tuần sau" },
      { todo: [""] },
      { h: "Vướng mắc" },
      { p: "" },
    ],
    trip: [
      { h: "Giấy tờ" },
      { todo: ["CCCD / hộ chiếu", "Vé", "Xác nhận khách sạn"] },
      { h: "Đồ dùng" },
      { todo: ["Sạc điện thoại", "Laptop và sạc", "Quần áo", "Thuốc"] },
      { h: "Công việc" },
      { todo: ["Tài liệu cuộc họp", "Danh thiếp"] },
    ],
  },
  en: {
    meeting: [
      { h: "Details" },
      { bullets: ["Date:", "Attendees:", "Chair:"] },
      { h: "Notes" },
      { p: "" },
      { h: "Decisions" },
      { bullets: [""] },
      { h: "Action items" },
      { todo: ["", ""] },
    ],
    weekly: [
      { h: "Done this week" },
      { bullets: [""] },
      { h: "Plan for next week" },
      { todo: [""] },
      { h: "Blockers" },
      { p: "" },
    ],
    trip: [
      { h: "Documents" },
      { todo: ["ID / passport", "Tickets", "Hotel confirmation"] },
      { h: "Things to pack" },
      { todo: ["Phone charger", "Laptop and charger", "Clothes", "Medicine"] },
      { h: "Work" },
      { todo: ["Meeting documents", "Business cards"] },
    ],
  },
};

function paragraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  if (text) p.insert(0, [new Y.XmlText(text)]);
  return p;
}

function toNodes(blocks: Block[]): Y.XmlElement[] {
  return blocks.map((b) => {
    if ("h" in b) {
      const h = new Y.XmlElement("heading");
      h.setAttribute("level", 2 as unknown as string);
      h.insert(0, [new Y.XmlText(b.h)]);
      return h;
    }
    if ("p" in b) return paragraph(b.p);
    const list = new Y.XmlElement("todo" in b ? "taskList" : "bulletList");
    const items = "todo" in b ? b.todo : b.bullets;
    list.insert(
      0,
      items.map((text) => {
        const item = new Y.XmlElement("todo" in b ? "taskItem" : "listItem");
        if ("todo" in b) item.setAttribute("checked", false as unknown as string);
        item.insert(0, [paragraph(text)]);
        return item;
      }),
    );
    return list;
  });
}

/** The body of a built-in template, as a Yjs state. */
export function builtinTemplateState(kind: BuiltinTemplate, lang: "vi" | "en"): Uint8Array {
  const doc = new Y.Doc();
  doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, toNodes(CONTENT[lang][kind]));
  return Y.encodeStateAsUpdate(doc);
}

/** A fresh copy of a template body for a new note: the update to store and its plain text. */
export function freshBody(templateState: Uint8Array): { update: Uint8Array; text: string } {
  const doc = new Y.Doc();
  replaceWithVersion(doc, templateState, null);
  return { update: Y.encodeStateAsUpdate(doc), text: plainText(doc) };
}

/** The body of a note as one state, for saving it as a template. */
export function stateOf(updates: Uint8Array[]): Uint8Array {
  const doc = new Y.Doc();
  for (const u of updates) {
    try {
      Y.applyUpdate(doc, u);
    } catch {
      // skip a damaged stored update
    }
  }
  return Y.encodeStateAsUpdate(doc);
}
