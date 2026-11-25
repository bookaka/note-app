import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { baseExtensions } from "../../editor-web/extensions";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { taskItems } from "../widget-data";
import { completeTask, effectiveTasks } from "./link";

const schema = getSchema(baseExtensions);
const TODAY = "2026-11-25";

function noteWithItems(store: LocalStore, items: [string, boolean][]) {
  const note = store.createNote({ title: "Chợ" });
  const doc = prosemirrorJSONToYDoc(
    schema,
    {
      type: "doc",
      content: [
        {
          type: "taskList",
          content: items.map(([text, checked]) => ({
            type: "taskItem",
            attrs: { checked },
            content: [{ type: "paragraph", content: [{ type: "text", text }] }],
          })),
        },
      ],
    },
    DOC_FRAGMENT_NAME,
  );
  store.appendBody(note.id, Y.encodeStateAsUpdate(doc), "");
  const merged = new Y.Doc();
  for (const u of store.loadBody(note.id)) Y.applyUpdate(merged, u);
  return { note, keys: taskItems(merged).map((i) => i.key) };
}

describe("tasks linked to checklist items (P14)", () => {
  it("shows a linked task as done when its item is ticked in the note", () => {
    const store = new LocalStore(openNodeDb());
    const { note, keys } = noteWithItems(store, [
      ["Mua sữa", false],
      ["Mua trứng", true],
    ]);
    const milk = store.createTask({
      title: "Mua sữa",
      day: TODAY,
      noteId: note.id,
      itemKey: keys[0]!,
    });
    const eggs = store.createTask({
      title: "Mua trứng",
      day: TODAY,
      noteId: note.id,
      itemKey: keys[1]!,
    });
    const plain = store.createTask({ title: "Việc khác", day: TODAY });
    const shown = effectiveTasks(store, store.listTasks(), TODAY);
    expect(shown.find((t) => t.id === milk.id)!.doneDay).toBeNull();
    expect(shown.find((t) => t.id === eggs.id)!.doneDay).toBe(TODAY);
    expect(shown.find((t) => t.id === plain.id)!.doneDay).toBeNull();
  });

  it("ticking the task ticks the item, and unticking the item reopens the task", () => {
    const store = new LocalStore(openNodeDb());
    const { note, keys } = noteWithItems(store, [["Mua sữa", false]]);
    const task = store.createTask({
      title: "Mua sữa",
      day: TODAY,
      noteId: note.id,
      itemKey: keys[0]!,
    });

    completeTask(store, task, true, TODAY);
    expect(effectiveTasks(store, store.listTasks(), TODAY)[0]!.doneDay).toBe(TODAY);
    const doc = new Y.Doc();
    for (const u of store.loadBody(note.id)) Y.applyUpdate(doc, u);
    expect(taskItems(doc)[0]!.checked).toBe(true);

    completeTask(store, store.getTask(task.id)!, false, TODAY);
    expect(effectiveTasks(store, store.listTasks(), TODAY)[0]!.doneDay).toBeNull();
  });

  it("falls back to the task's own state when the item is gone", () => {
    const store = new LocalStore(openNodeDb());
    const task = store.createTask({
      title: "Mua sữa",
      day: TODAY,
      noteId: "no-such-note",
      itemKey: "1:2",
    });
    store.setTaskDone(task.id, true, TODAY);
    expect(effectiveTasks(store, store.listTasks(), TODAY)[0]!.doneDay).toBe(TODAY);
  });

  it("does not tick the note's item when a repeating task is done for one day", () => {
    const store = new LocalStore(openNodeDb());
    const { note, keys } = noteWithItems(store, [["Uống vitamin", false]]);
    const task = store.createTask({
      title: "Uống vitamin",
      day: TODAY,
      repeat: "daily",
      noteId: note.id,
      itemKey: keys[0]!,
    });
    completeTask(store, task, true, TODAY);
    const doc = new Y.Doc();
    for (const u of store.loadBody(note.id)) Y.applyUpdate(doc, u);
    expect(taskItems(doc)[0]!.checked).toBe(false);
  });
});
