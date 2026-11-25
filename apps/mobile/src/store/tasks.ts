/**
 * Tasks (P14) in the local store. Every change is queued for the person's other devices through
 * the personal item sync (kind "task"); a task removed here is sent as a removal.
 */
import type { StoreContext } from "./context";
import { recordItem } from "./items";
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
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function listTasks(ctx: StoreContext): Task[] {
  return ctx.db
    .all<Row>("SELECT * FROM tasks WHERE space = ? ORDER BY created_at, id", ctx.space)
    .map(toTask);
}

export function getTask(ctx: StoreContext, id: string): Task | undefined {
  const r = ctx.db.get<Row>("SELECT * FROM tasks WHERE id = ? AND space = ?", id, ctx.space);
  return r ? toTask(r) : undefined;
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
  ctx.db.run(
    `INSERT INTO tasks (id, space, title, day, start_min, end_min, remind_min, repeat, list, priority,
                        done_day, note_id, item_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, day = excluded.day,
       start_min = excluded.start_min, end_min = excluded.end_min, remind_min = excluded.remind_min,
       repeat = excluded.repeat, list = excluded.list, priority = excluded.priority,
       done_day = excluded.done_day, note_id = excluded.note_id, item_key = excluded.item_key,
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
    createdAt: now,
    updatedAt: now,
  };
  if (!validTask(t)) throw new InvalidTaskError();
  ctx.db.tx(() => write(ctx, t));
  return t;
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
    write(ctx, t);
    return t;
  });
}

/** Marks a task done (on `today`) or open again. */
export function setTaskDone(
  ctx: StoreContext,
  id: string,
  done: boolean,
  today: string,
): Task | undefined {
  return updateTask(ctx, id, { doneDay: done ? today : null });
}

export function deleteTask(ctx: StoreContext, id: string): void {
  ctx.db.tx(() => {
    if (ctx.db.run("DELETE FROM tasks WHERE id = ? AND space = ?", id, ctx.space).changes > 0) {
      recordItem(ctx, "task", id);
    }
  });
}
