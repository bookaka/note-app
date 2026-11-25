import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../editor-web/extensions";
import { LocalStore } from "./store";
import { openNodeDb } from "./store/node-db";
import { applyWidgetCheck, parseQueuedChecks } from "./widget-actions";
import { buildSnapshot, taskItems, WIDGET_MAX_ITEMS } from "./widget-data";
import { widgetTasks } from "./widget-tasks";

const schema = getSchema(baseExtensions);

/** A body as the real editor stores it. */
function body(items: [string, boolean][], extra = "Ghi chú"): Uint8Array {
  const json = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: extra }] },
      {
        type: "taskList",
        content: items.map(([text, checked]) => ({
          type: "taskItem",
          attrs: { checked },
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        })),
      },
    ],
  };
  const doc = prosemirrorJSONToYDoc(schema, json, DOC_FRAGMENT_NAME);
  return Y.encodeStateAsUpdate(doc);
}

const docOf = (u: Uint8Array) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, u);
  return d;
};

describe("widget to-dos (P10)", () => {
  it("reads checklist items and their state from a real editor body", () => {
    const items = taskItems(
      docOf(
        body([
          ["Mua sữa", false],
          ["Gọi điện", true],
          ["Trả sách", false],
        ]),
      ),
    );
    expect(items.map(({ text, checked }) => ({ text, checked }))).toEqual([
      { text: "Mua sữa", checked: false },
      { text: "Gọi điện", checked: true },
      { text: "Trả sách", checked: false },
    ]);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
    expect(items[0]!.key).toMatch(/^\d+:\d+$/);
  });

  it("shows pinned notes first and caps notes and items", () => {
    const bodies: Record<string, Uint8Array> = {
      a: body([
        ["a1", false],
        ["a2", true],
      ]),
      b: body(Array.from({ length: 10 }, (_, i) => [`b${i}`, false] as [string, boolean])),
      c: body([["c1", false]]),
      d: body([["d1", false]]),
    };
    const snap = buildSnapshot(
      ["a", "b", "c", "d"].map((id) => ({ id, title: id.toUpperCase(), pinned: true })),
      (id) => [bodies[id]!],
      1,
      { title: "To-do", empty: "Nothing to do", more: "{count} more" },
      "guest",
    );
    expect(snap.notes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(snap.notes[0]).toMatchObject({ openCount: 1, doneCount: 1 });
    expect(snap.notes[0]!.open.map((i) => i.text)).toEqual(["a1"]);
    expect(snap.notes.flatMap((n) => n.open)).toHaveLength(WIDGET_MAX_ITEMS);
    expect(snap.space).toBe("guest");
    expect(snap.notes[1]!.openCount).toBe(10);
    expect(snap.pinned).toBe(true);
  });

  it("with nothing pinned, skips recent notes without open items", () => {
    const bodies: Record<string, Uint8Array> = {
      done: body([["x", true]]),
      plain: body([], "no list"),
      todo: body([["y", false]]),
    };
    const snap = buildSnapshot(
      ["done", "plain", "todo"].map((id) => ({ id, title: id, pinned: false })),
      (id) => [bodies[id]!],
      1,
      { title: "To-do", empty: "Nothing to do", more: "{count} more" },
      "guest",
    );
    expect(snap.notes.map((n) => n.id)).toEqual(["todo"]);
    expect(snap.pinned).toBe(false);
  });
});

describe("checking to-dos from the widget (P12)", () => {
  it("marks exactly the tapped item done, even after the note changed, as one stored edit", () => {
    const store = new LocalStore(openNodeDb());
    const note = store.createNote({ title: "Chợ" });
    store.appendBody(
      note.id,
      body([
        ["Rau", false],
        ["Thịt", false],
      ]),
      "",
    );
    const snap = buildSnapshot(
      [{ id: note.id, title: "Chợ", pinned: true }],
      (id) => store.loadBody(id),
      1,
      { title: "", empty: "", more: "" },
      store.space,
    );
    const thit = snap.notes[0]!.open.find((i) => i.text === "Thịt")!;

    // Meanwhile another device adds an item at the top: the key still finds "Thịt".
    const doc = docOf(Y.mergeUpdates(store.loadBody(note.id)));
    const before = Y.encodeStateVector(doc);
    const list = doc.getXmlFragment(DOC_FRAGMENT_NAME).get(1) as Y.XmlElement;
    const item = new Y.XmlElement("taskItem");
    item.setAttribute("checked", false as unknown as string);
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("Trứng")]);
    item.insert(0, [p]);
    list.insert(0, [item]);
    store.appendBody(note.id, Y.encodeStateAsUpdate(doc, before), "");

    const stored = store.loadBody(note.id).length;
    expect(applyWidgetCheck(store, { noteId: note.id, key: thit.key })).toBe(true);
    expect(store.loadBody(note.id).length).toBe(stored + 1);
    const after = taskItems(docOf(Y.mergeUpdates(store.loadBody(note.id))));
    expect(after.map((i) => [i.text, i.checked])).toEqual([
      ["Trứng", false],
      ["Rau", false],
      ["Thịt", true],
    ]);
    // A second tap (or a late one from iOS) changes nothing.
    expect(applyWidgetCheck(store, { noteId: note.id, key: thit.key })).toBe(false);
    expect(applyWidgetCheck(store, { noteId: "nope", key: thit.key })).toBe(false);
  });

  it("ignores taps on locked notes and malformed queued taps", () => {
    const store = new LocalStore(openNodeDb());
    const note = store.createNote({ title: "x" });
    store.appendBody(note.id, body([["a", false]]), "");
    const key = taskItems(docOf(Y.mergeUpdates(store.loadBody(note.id))))[0]!.key;
    store.setLocked(note.id, true);
    expect(applyWidgetCheck(store, { noteId: note.id, key })).toBe(false);
    expect(parseQueuedChecks('[{"noteId":"n","key":"1:2"},{"noteId":3},"x"]')).toEqual([
      { noteId: "n", key: "1:2" },
    ]);
    expect(parseQueuedChecks("not json")).toEqual([]);
    expect(parseQueuedChecks(null)).toEqual([]);
  });

  it("shows today's open tasks first and hides the note items that became tasks", () => {
    const now = Date.UTC(2026, 10, 25, 3);
    const store = new LocalStore(openNodeDb(), { now: () => now });
    const note = store.createNote({ title: "Chợ" });
    store.appendBody(
      note.id,
      body([
        ["sữa", false],
        ["trứng", false],
      ]),
      "",
    );
    const doc = docOf(store.loadBody(note.id)[0]!);
    const sua = taskItems(doc)[0]!;
    const today = "2026-11-25";
    store.createTask({
      title: "sữa",
      day: today,
      startMin: 600,
      noteId: note.id,
      itemKey: sua.key,
    });
    store.createTask({ title: "Gọi khách", day: today, startMin: 540 });
    store.createTask({ title: "Xong rồi", day: today });
    const done = store.listTasks().find((t) => t.title === "Xong rồi")!;
    store.setTaskDone(done.id, true, today);
    store.createTask({ title: "Mai", day: "2026-11-26" });

    const part = widgetTasks(store, now, "vi");
    expect(part.list.map((t) => t.title)).toEqual(["Gọi khách", "sữa"]);
    expect(part.open).toBe(2);
    const snap = buildSnapshot(
      store.widgetNotes(),
      (id) => store.loadBody(id),
      now,
      { title: "", empty: "", more: "" },
      store.space,
      part,
    );
    expect(snap.tasks).toHaveLength(2);
    // "sữa" is a task now; only "trứng" stays in the note section.
    expect(snap.notes[0]!.open.map((i) => i.text)).toEqual(["trứng"]);
  });
});
