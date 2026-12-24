/**
 * Tasks (P14) in the local store. Every change is queued for the person's other devices through
 * the personal item sync (kind "task"); a task removed here is sent as a removal.
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";
import { addDoneDay, allDoneDays, doneDaysOf, removeDoneDay } from "./task-done";
import { type Repeat, type Task, type TaskInput, validTask } from "../tasks/model";

export class InvalidTaskError extends Error {
  constructor() {
    super("task: invalid");
    this.name = "InvalidTaskError";
  }
}

interface Row {
  id: string;
  title: string;
  day: string | null;
  start_min: number | null;
  end_min: number | null;
  remind_min: number | null;
  repeat: Repeat;
  list: string;
  priority: number;
  done_day: string | null;
  note_id: string | null;
  item_key: string | null;
  parent_id: string | null;
  sort_order: number | null;
  created_at: number;
  updated_at: number;
}

const toTask = (r: Row): Task => ({
  id: r.id,
  title: r.title,
  day: r.day,
  startMin: r.start_min,
  endMin: r.end_min,
  remindMin: r.remind_min,
  repeat: r.repeat,
  list: r.list,
  priority: r.priority === 1,
  doneDay: r.done_day,
  noteId: r.note_id,
  itemKey: r.item_key,
  parentId: r.parent_id,
  order: r.sort_order,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function listTasks(ctx: StoreContext): Task[] {
  const days = allDoneDays(ctx);
  return ctx.db
    .all<Row>(
      "SELECT * FROM tasks WHERE space = ? AND parent_id IS NULL ORDER BY created_at, id",
      ctx.space,
    )
    .map((r) =>
      r.repeat === "none" ? toTask(r) : { ...toTask(r), doneDays: days.get(r.id) ?? [] },
    );
}

/** The steps of every task that has some, oldest first, by the task's id. */
export function allSubtasks(ctx: StoreContext): Record<string, Task[]> {
  const out: Record<string, Task[]> = {};
  for (const r of ctx.db.all<Row>(
    "SELECT * FROM tasks WHERE space = ? AND parent_id IS NOT NULL ORDER BY created_at, id",
    ctx.space,
  )) {
    (out[r.parent_id!] ??= []).push(toTask(r));
  }
  return out;
}

/** The steps of a task, oldest first. */
export function subtasksOf(ctx: StoreContext, parentId: string): Task[] {
  return ctx.db
    .all<Row>(
      "SELECT * FROM tasks WHERE space = ? AND parent_id = ? ORDER BY created_at, id",
      ctx.space,
      parentId,
    )
    .map(toTask);
}

export function getTask(ctx: StoreContext, id: string): Task | undefined {
  const r = ctx.db.get<Row>("SELECT * FROM tasks WHERE id = ? AND space = ?", id, ctx.space);
  if (!r) return undefined;
  return r.repeat === "none" ? toTask(r) : { ...toTask(r), doneDays: doneDaysOf(ctx, id) };
}

/** The task made from a checklist item of a note, if there is one. */
export function taskForItem(ctx: StoreContext, noteId: string, itemKey: string): Task | undefined {
  const r = ctx.db.get<Row>(
    "SELECT * FROM tasks WHERE space = ? AND note_id = ? AND item_key = ?",
    ctx.space,
    noteId,
    itemKey,
  );
  return r ? toTask(r) : undefined;
}

export function tasksOfNote(ctx: StoreContext, noteId: string): Task[] {
  return ctx.db
    .all<Row>(
      "SELECT * FROM tasks WHERE space = ? AND note_id = ? ORDER BY created_at",
      ctx.space,
      noteId,
    )
    .map(toTask);
}

function write(ctx: StoreContext, t: Task): void {
  // before the task, so other devices hear of the day first
  if (t.repeat !== "none" && t.doneDay !== null) addDoneDay(ctx, t.id, t.doneDay);
  ctx.db.run(
    `INSERT INTO tasks (id, space, title, day, start_min, end_min, remind_min, repeat, list, priority,
                        done_day, note_id, item_key, parent_id, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, day = excluded.day,
       start_min = excluded.start_min, end_min = excluded.end_min, remind_min = excluded.remind_min,
       repeat = excluded.repeat, list = excluded.list, priority = excluded.priority,
       done_day = excluded.done_day, note_id = excluded.note_id, item_key = excluded.item_key,
       parent_id = excluded.parent_id, sort_order = excluded.sort_order,
       updated_at = excluded.updated_at`,
    t.id,
    ctx.space,
    t.title,
    t.day,
    t.startMin,
    t.endMin,
    t.remindMin,
    t.repeat,
    t.list,
    t.priority ? 1 : 0,
    t.doneDay,
    t.noteId,
    t.itemKey,
    t.parentId,
    t.order,
    t.createdAt,
    t.updatedAt,
  );
  recordItem(ctx, "task", t.id);
}

export function createTask(ctx: StoreContext, input: TaskInput): Task {
  const now = ctx.now();
  const t: Task = {
    id: ctx.newId(),
    title: input.title.normalize("NFC").trim(),
    day: input.day ?? null,
    startMin: input.startMin ?? null,
    endMin: input.endMin ?? null,
    remindMin: input.remindMin ?? null,
    repeat: input.repeat ?? "none",
    list: (input.list ?? "").normalize("NFC").trim(),
    priority: input.priority ?? false,
    doneDay: null,
    noteId: input.noteId ?? null,
    itemKey: input.itemKey ?? null,
    parentId: input.parentId ?? null,
    order: input.order ?? null,
    createdAt: now,
    updatedAt: now,
  };
  if (!validTask(t)) throw new InvalidTaskError();
  return ctx.db.tx(() => {
    if (t.parentId !== null) {
      // a step belongs to a top-level task and has nothing of its own to schedule
      const parent = getTask(ctx, t.parentId);
      if (!parent || parent.parentId !== null) throw new InvalidTaskError();
      t.day = null;
      t.startMin = t.endMin = t.remindMin = null;
      t.repeat = "none";
      t.noteId = t.itemKey = null;
    }
    write(ctx, t);
    return t;
  });
}

export function updateTask(
  ctx: StoreContext,
  id: string,
  patch: Partial<TaskInput> & { doneDay?: string | null },
): Task | undefined {
  return ctx.db.tx(() => {
    const old = getTask(ctx, id);
    if (!old) return undefined;
    const t: Task = {
      ...old,
      ...patch,
      title: (patch.title ?? old.title).normalize("NFC").trim(),
      list: (patch.list ?? old.list).normalize("NFC").trim(),
      updatedAt: ctx.now(),
    } as Task;
    if (!validTask(t)) throw new InvalidTaskError();
    if (old.repeat !== "none" && old.doneDay !== null && patch.doneDay === null) {
      removeDoneDay(ctx, id, old.doneDay);
    }
    write(ctx, t);
    return getTask(ctx, id);
  });
}

/**
 * Marks a task done (on `today`) or open again. A repeating task gains or loses that day only: the
 * others stay in its history, and its `doneDay` is the last of them.
 */
export function setTaskDone(
  ctx: StoreContext,
  id: string,
  done: boolean,
  today: string,
): Task | undefined {
  return ctx.db.tx(() => {
    const old = getTask(ctx, id);
    if (!old || old.repeat === "none") {
      return updateTask(ctx, id, { doneDay: done ? today : null });
    }
    if (done) addDoneDay(ctx, id, today);
    else removeDoneDay(ctx, id, today);
    return updateTask(ctx, id, { doneDay: doneDaysOf(ctx, id).at(-1) ?? null });
  });
}

/** Gives the tasks the places 0, 1, 2… in the order of the ids (they were moved by hand). */
export function reorderTasks(ctx: StoreContext, ids: string[]): void {
  ctx.db.tx(() => {
    ids.forEach((id, order) => {
      const t = getTask(ctx, id);
      if (t && t.order !== order) write(ctx, { ...t, order, updatedAt: ctx.now() });
    });
  });
}

/** Puts back a task that was deleted (undo), with the same id so other devices see it return. */
export function restoreTask(ctx: StoreContext, t: Task): void {
  if (!validTask(t)) throw new InvalidTaskError();
  ctx.db.tx(() => write(ctx, { ...t, updatedAt: ctx.now() }));
}

export function deleteTask(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    // the steps of a task go with it
    for (const step of subtasksOf(ctx, id)) deleteTask(ctx, step.id);
    if (ctx.db.run("DELETE FROM tasks WHERE id = ? AND space = ?", id, ctx.space).changes > 0) {
      recordItem(ctx, "task", id);
    }
  });
}
