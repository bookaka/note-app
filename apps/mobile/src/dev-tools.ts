/**
 * Development helpers (shown only in development builds): a note of about 100,000 characters
 * written through the real store, for the large-note check (R1.AC6).
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "./note-text";
import type { LocalStore } from "./store";

export function createLargeTestNote(store: LocalStore): string {
  const note = store.createNote({ title: "100k" });
  const doc = new Y.Doc();
  doc.transact(() => {
    const fragment = doc.getXmlFragment(DOC_FRAGMENT_NAME);
    for (let i = 0; i < 1000; i++) {
      const p = new Y.XmlElement("paragraph");
      fragment.insert(fragment.length, [p]);
      const text = new Y.XmlText();
      p.insert(0, [text]);
      text.insert(0, `Đoạn ${i}: ${"chữ tiếng Việt ".repeat(7)}`);
    }
  });
  store.appendBody(note.id, Y.encodeStateAsUpdate(doc), plainText(doc));
  return note.id;
}
