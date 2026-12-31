import { describe, expect, it } from "vitest";
import type { WidgetSnapshot } from "../widget-data";
import { withChecked } from "./optimistic";

const snap: WidgetSnapshot = {
  version: 2,
  space: "s",
  updatedAt: 0,
  pinned: false,
  labels: { title: "To-do", empty: "", more: "{count} more" },
  notes: [
    {
      id: "n1",
      title: "A",
      open: [
        { key: "1:1", text: "milk" },
        { key: "1:2", text: "eggs" },
      ],
      openCount: 3,
      doneCount: 0,
    },
  ],
  tasks: [{ id: "t1", title: "Call", time: "", late: false }],
  tasksOpen: 2,
  tasksDone: 1,
};

describe("the widget right after a tap", () => {
  it("drops a ticked task and moves the counts", () => {
    const next = withChecked(snap, { taskId: "t1" });
    expect(next.tasks).toEqual([]);
    expect(next.tasksOpen).toBe(1);
    expect(next.tasksDone).toBe(2);
  });
  it("drops a ticked to-do of a note", () => {
    const next = withChecked(snap, { noteId: "n1", key: "1:1" });
    expect(next.notes[0]!.open.map((i) => i.key)).toEqual(["1:2"]);
    expect(next.notes[0]!.openCount).toBe(2);
    expect(next.notes[0]!.doneCount).toBe(1);
  });
  it("keeps the snapshot when the tap matches nothing shown", () => {
    expect(withChecked(snap, { taskId: "gone" })).toBe(snap);
    expect(withChecked(snap, { noteId: "n1", key: "9:9" })).toBe(snap);
  });
});
