import { describe, expect, it } from "vitest";
import { LocalStore } from ".";
import { InvalidTaskError } from "./tasks";
import { openNodeDb } from "./node-db";

const NOW = Date.UTC(2026, 10, 25, 3);
const device = () => new LocalStore(openNodeDb(), { now: () => NOW });

describe("tasks in the local store (P14)", () => {
  it("creates, changes, ticks and removes a task, queueing each change for sync", () => {
    const s = device();
    const t = s.createTask({
      title: "  Gọi khách ABC ",
      day: "2026-11-26",
      startMin: 540,
      endMin: 600,
      remindMin: 15,
      list: "Công việc",
      priority: true,
    });
    expect(t).toMatchObject({
      title: "Gọi khách ABC",
      repeat: "none",
      doneDay: null,
      priority: true,
    });
    expect(s.listTasks()).toHaveLength(1);
    expect(s.queuedItems(10).map((i) => [i.kind, i.id])).toEqual([["task", t.id]]);

    s.updateTask(t.id, { title: "Gọi khách XYZ", startMin: 600, endMin: 660 });
    expect(s.getTask(t.id)).toMatchObject({ title: "Gọi khách XYZ", startMin: 600, endMin: 660 });
    s.setTaskDone(t.id, true, "2026-11-26");
    expect(s.getTask(t.id)!.doneDay).toBe("2026-11-26");
    s.setTaskDone(t.id, false, "2026-11-26");
    expect(s.getTask(t.id)!.doneDay).toBeNull();

    s.deleteTask(t.id);
    expect(s.listTasks()).toEqual([]);
    // The removal is what is queued now.
    expect(s.queuedItems(10).map((i) => [i.kind, i.data])).toEqual([["task", null]]);
  });

  it("refuses a task the server would refuse", () => {
    const s = device();
    expect(() => s.createTask({ title: "" })).toThrow(InvalidTaskError);
    expect(() =>
      s.createTask({ title: "x", day: "2026-11-26", startMin: 600, endMin: 540 }),
    ).toThrow(InvalidTaskError);
    expect(() => s.createTask({ title: "x", remindMin: 15 })).toThrow(InvalidTaskError);
    const t = s.createTask({ title: "x" });
    expect(() => s.updateTask(t.id, { startMin: 600 })).toThrow(InvalidTaskError); // a time needs a day
    expect(s.getTask(t.id)!.startMin).toBeNull();
  });

  it("finds the task of a checklist item", () => {
    const s = device();
    const t = s.createTask({ title: "Mua sữa", day: "2026-11-26", noteId: "n1", itemKey: "12:3" });
    expect(s.taskForItem("n1", "12:3")?.id).toBe(t.id);
    expect(s.taskForItem("n1", "12:4")).toBeUndefined();
    expect(s.tasksOfNote("n1").map((x) => x.id)).toEqual([t.id]);
  });

  it("carries a task to another device and applies a change from there", () => {
    const a = device();
    const b = device();
    a.useSpace("user:u1");
    b.useSpace("user:u1");
    const t = a.createTask({
      title: "Họp",
      day: "2026-11-26",
      startMin: 840,
      endMin: 900,
      remindMin: 5,
      repeat: "weekly",
      list: "Nhóm",
      priority: true,
      noteId: "n1",
      itemKey: "1:2",
    });
    const sent = a.queuedItems(10)[0]!;
    b.applyRemoteItems([{ kind: "task", id: sent.id, data: sent.data, deleted: false }]);
    expect(b.getTask(t.id)).toMatchObject({
      title: "Họp",
      day: "2026-11-26",
      startMin: 840,
      endMin: 900,
      remindMin: 5,
      repeat: "weekly",
      list: "Nhóm",
      priority: true,
      noteId: "n1",
      itemKey: "1:2",
      doneDay: null,
    });
    expect(b.queuedItems(10)).toEqual([]); // nothing echoes back

    a.setTaskDone(t.id, true, "2026-11-26");
    const next = a.queuedItems(10)[0]!;
    b.applyRemoteItems([{ kind: "task", id: next.id, data: next.data, deleted: false }]);
    expect(b.getTask(t.id)!.doneDay).toBe("2026-11-26");

    b.applyRemoteItems([{ kind: "task", id: t.id, data: null, deleted: true }]);
    expect(b.getTask(t.id)).toBeUndefined();
  });

  it("ignores a task from the server whose fields make no sense", () => {
    const s = device();
    s.useSpace("user:u1");
    const id = "aaaaaaaa-1111-4111-8111-111111111111";
    s.applyRemoteItems([
      {
        kind: "task",
        id,
        data: {
          title: "x",
          day: null,
          start: 600,
          end: null,
          remind: null,
          repeat: "none",
          list: "",
          priority: false,
          done_day: null,
          note_id: null,
          item_key: null,
          created_at: 1,
        },
        deleted: false,
      },
    ]);
    expect(s.listTasks()).toEqual([]); // a time without a day
  });

  it("goes with the account space: guest tasks are adopted, a wipe removes them", () => {
    const s = device();
    s.createTask({ title: "guest task" });
    s.adoptGuest("user:u9");
    s.useSpace("user:u9");
    expect(s.listTasks().map((t) => t.title)).toEqual(["guest task"]);
    expect(s.queuedItems(10).map((i) => i.kind)).toEqual(["task"]);
    s.wipeSpace("user:u9");
    expect(s.listTasks()).toEqual([]);
  });
});
