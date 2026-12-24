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

  it("brings a deleted task back under the same id (undo)", () => {
    const s = device();
    const t = s.createTask({
      title: "Nộp báo cáo",
      day: "2026-11-26",
      startMin: 540,
      remindMin: 5,
    });
    s.deleteTask(t.id);
    expect(s.listTasks()).toEqual([]);
    s.restoreTask(t);
    expect(s.getTask(t.id)).toMatchObject({ title: "Nộp báo cáo", startMin: 540, remindMin: 5 });
    // What goes out is the task again, not the removal.
    expect(s.queuedItems(10).map((i) => [i.kind, i.id, i.data !== null])).toEqual([
      ["task", t.id, true],
    ]);
  });

  it("keeps steps under a task, drops their schedule and deletes them with it", () => {
    const s = device();
    const parent = s.createTask({ title: "Chuyến đi", day: "2026-11-26", startMin: 540 });
    const step = s.createTask({
      title: "Đặt vé",
      parentId: parent.id,
      day: "2026-11-27",
      startMin: 600,
      remindMin: 5,
      repeat: "daily",
    });
    expect(step).toMatchObject({ parentId: parent.id, day: null, startMin: null, repeat: "none" });
    // steps are not part of the lists of tasks
    expect(s.listTasks().map((t) => t.id)).toEqual([parent.id]);
    expect(s.subtasksOf(parent.id).map((t) => t.title)).toEqual(["Đặt vé"]);
    // one level only, and the parent must exist
    expect(() => s.createTask({ title: "x", parentId: step.id })).toThrow(InvalidTaskError);
    expect(() => s.createTask({ title: "x", parentId: "nope" })).toThrow(InvalidTaskError);
    // what goes to the server names the parent
    expect(s.queuedItems(10).find((i) => i.id === step.id)?.data).toMatchObject({
      parent: parent.id,
      day: null,
    });

    s.deleteTask(parent.id);
    expect(s.subtasksOf(parent.id)).toEqual([]);
    s.restoreTask(parent);
    s.restoreTask(step);
    expect(s.subtasksOf(parent.id)).toHaveLength(1);
  });

  it("keeps the order the person gave to tasks without a time", () => {
    const s = device();
    const a = s.createTask({ title: "a", day: "2026-11-25" });
    const b = s.createTask({ title: "b", day: "2026-11-25" });
    const c = s.createTask({ title: "c", day: "2026-11-25" });
    s.reorderTasks([c.id, a.id, b.id]);
    expect(
      s
        .listTasks()
        .map((t) => [t.title, t.order] as const)
        .sort((x, y) => x[0].localeCompare(y[0])),
    ).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 0],
    ]);
    expect(s.queuedItems(10).find((i) => i.id === c.id)?.data).toMatchObject({ order: 0 });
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

describe("the days a repeating task was done", () => {
  const habit = (s: LocalStore) =>
    s.createTask({ title: "Uống thuốc", day: "2026-11-01", repeat: "daily" });

  it("keeps every day, and unticking one leaves the others", () => {
    const s = device();
    const t = habit(s);
    for (const d of ["2026-11-24", "2026-11-23", "2026-11-25"]) s.setTaskDone(t.id, true, d);
    expect(s.getTask(t.id)).toMatchObject({
      doneDay: "2026-11-25",
      doneDays: ["2026-11-23", "2026-11-24", "2026-11-25"],
    });
    s.setTaskDone(t.id, false, "2026-11-25");
    expect(s.listTasks()[0]).toMatchObject({
      doneDay: "2026-11-24",
      doneDays: ["2026-11-23", "2026-11-24"],
    });
    s.setTaskDone(t.id, false, "2026-11-23");
    s.updateTask(t.id, { doneDay: null });
    expect(s.getTask(t.id)).toMatchObject({ doneDay: null, doneDays: [] });
  });

  it("queues one item per day, named after the task and the day", () => {
    const s = device();
    const t = habit(s);
    s.setTaskDone(t.id, true, "2026-11-25");
    const done = s.queuedItems(10).find((i) => i.kind === "done")!;
    expect(done.id).toBe(`${t.id.slice(0, -8)}20261125`);
    expect(done.data).toEqual({ task: t.id, day: "2026-11-25" });
    s.setTaskDone(t.id, false, "2026-11-25");
    expect(s.queuedItems(10).find((i) => i.kind === "done")!.data).toBeNull();
  });

  it("comes back with a task whose removal is undone, and a one-off task has none", () => {
    const s = device();
    const t = habit(s);
    s.setTaskDone(t.id, true, "2026-11-24");
    const before = s.getTask(t.id)!;
    s.deleteTask(t.id);
    s.restoreTask(before);
    expect(s.getTask(t.id)!.doneDays).toEqual(["2026-11-24"]);
    const once = s.createTask({ title: "Một lần" });
    s.setTaskDone(once.id, true, "2026-11-24");
    expect(s.getTask(once.id)!.doneDays).toBeUndefined();
    expect(s.queuedItems(20).filter((i) => i.kind === "done")).toHaveLength(1);
  });

  it("follows the last day of an app that does not know the history", () => {
    const s = device();
    s.useSpace("user:u1");
    const id = "5f0a3c1e-1111-4222-8333-444455556666";
    const remote = (done_day: string | null) =>
      s.applyRemoteItems([
        {
          kind: "task",
          id,
          deleted: false,
          data: { title: "x", day: "2026-11-01", repeat: "daily", done_day, created_at: 1 },
        },
      ]);
    remote("2026-11-23");
    remote("2026-11-24");
    expect(s.getTask(id)!.doneDays).toEqual(["2026-11-23", "2026-11-24"]);
    remote(null); // unticked there
    expect(s.getTask(id)!.doneDays).toEqual(["2026-11-23"]);
    expect(s.queuedItems(10)).toEqual([]);
    // an item whose id does not fit its task and day is not taken
    s.applyRemoteItems([
      { kind: "done", id, deleted: false, data: { task: id, day: "2026-11-20" } },
    ]);
    expect(s.getTask(id)!.doneDays).toEqual(["2026-11-23"]);
  });
});
