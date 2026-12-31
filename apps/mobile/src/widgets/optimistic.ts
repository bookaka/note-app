/**
 * The widget as it will look once a tap is saved: the tapped to-do or task is gone and the counts
 * moved. The widget task draws this at once, before it opens the store, so a tap shows without
 * waiting for the slower save and rebuild.
 */
import type { WidgetSnapshot } from "../widget-data";

export type WidgetTap = { noteId: string; key: string } | { taskId: string };

export function withChecked(snapshot: WidgetSnapshot, tap: WidgetTap): WidgetSnapshot {
  if ("taskId" in tap) {
    const tasks = snapshot.tasks ?? [];
    if (!tasks.some((t) => t.id === tap.taskId)) return snapshot;
    return {
      ...snapshot,
      tasks: tasks.filter((t) => t.id !== tap.taskId),
      tasksOpen: Math.max(0, (snapshot.tasksOpen ?? tasks.length) - 1),
      tasksDone: (snapshot.tasksDone ?? 0) + 1,
    };
  }
  let changed = false;
  const notes = snapshot.notes.map((n) => {
    if (n.id !== tap.noteId || !n.open.some((i) => i.key === tap.key)) return n;
    changed = true;
    return {
      ...n,
      open: n.open.filter((i) => i.key !== tap.key),
      openCount: Math.max(0, n.openCount - 1),
      doneCount: n.doneCount + 1,
    };
  });
  return changed ? { ...snapshot, notes } : snapshot;
}
