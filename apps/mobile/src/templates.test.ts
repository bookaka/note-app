import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../editor-web/extensions";
import { LocalStore } from "./store";
import { openNodeDb } from "./store/node-db";
import { BUILTIN_TEMPLATES, builtinTemplateState, freshBody, stateOf } from "./templates";
import { taskItems } from "./widget-data";

const schema = getSchema(baseExtensions);
const docOf = (u: Uint8Array) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, u);
  return d;
};

describe("templates (P11)", () => {
  it("built-in templates are valid documents for the real editor, in both languages", () => {
    for (const lang of ["vi", "en"] as const) {
      for (const kind of BUILTIN_TEMPLATES) {
        const doc = docOf(builtinTemplateState(kind, lang));
        const node = yXmlFragmentToProseMirrorRootNode(
          doc.getXmlFragment(DOC_FRAGMENT_NAME),
          schema,
        );
        expect(() => node.check()).not.toThrow();
        expect(node.childCount).toBeGreaterThan(2);
      }
    }
    const trip = taskItems(docOf(builtinTemplateState("trip", "vi")));
    expect(trip[0]).toMatchObject({ text: "CCCD / hộ chiếu", checked: false });
  });

  it("a note from a template gets its own copy, and a note can be saved as a template", () => {
    const store = new LocalStore(openNodeDb());
    const state = builtinTemplateState("meeting", "en");
    const a = freshBody(state);
    const b = freshBody(state);
    // Two notes from one template share no Yjs items: merging them would duplicate the text.
    const merged = docOf(Y.mergeUpdates([a.update, b.update]));
    expect(merged.getXmlFragment(DOC_FRAGMENT_NAME).length).toBe(
      2 * docOf(a.update).getXmlFragment(DOC_FRAGMENT_NAME).length,
    );
    expect(a.text).toContain("Action items");

    const note = store.createNote({ title: "Họp" });
    store.appendBody(note.id, a.update, a.text);
    const saved = store.saveTemplate("  Họp tuần  ", stateOf(store.loadBody(note.id)));
    expect(store.listTemplates().map((t) => t.name)).toEqual(["Họp tuần"]);
    expect(freshBody(store.templateBody(saved.id)!).text).toBe(a.text);
    store.deleteTemplate(saved.id);
    expect(store.listTemplates()).toEqual([]);
  });
});
