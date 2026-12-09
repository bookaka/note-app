/**
 * The to-do snapshot the home-screen widgets show (P10): open checklist items of the pinned notes
 * (or, with none pinned, of the most recently edited notes that have some). The widgets run outside
 * the app, so the app writes this snapshot for them; it holds titles and item text only, stays on
 * the device and is cleared on sign-out.
 *
 * P12: each open item carries a key (the Yjs id of its task item), so a tap on the widget can mark
 * exactly that item done, wherever it moved in the note meanwhile.
 */
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME } from "@note/shared";

export const WIDGET_MAX_NOTES = 3;
export const WIDGET_MAX_ITEMS = 8;

export interface WidgetNote {
  id: string;
  title: string;
  open: WidgetItem[]; // the open items shown (at most WIDGET_MAX_ITEMS over all notes)
  openCount: number; // all open items of the note
  doneCount: number;
}

export interface WidgetItem {
  key: string;
  text: string;
}

/** A task of today on the widget (P14); `time` is already worded in the app's language. */
export interface WidgetTask {
  id: string;
  title: string;
  time: string;
  late: boolean;
}

/** Texts the widget shows, in the app's language (widgets cannot read the app's catalogs). */
export interface WidgetLabels {
  title: string;
  empty: string;
  more: string; // "{count} more"
  /** The app's language, for wording the times of tasks again after a tap on the widget. */
  lang?: "vi" | "en";
  /** The quick-add widget's title. */
  quick?: string;
  /** Texts of the Today widget (absent in snapshots written before it had them). */
  today?: string; // "Today"
  left?: string; // "to do"
  allDone?: string; // "All done"
  tasksToday?: string; // "{count} done today"
  calm?: string; // "A calm day."
  none?: string; // "Nothing planned"
  add?: string; // "Add a task"
}

export interface WidgetSnapshot {
  version: 2;
  /** The store space the notes belong to (the widget's tap handler opens that space). */
  space: string;
  updatedAt: number;
  notes: WidgetNote[];
  /** True when the notes are the user's pins; false when the widget picked recent notes. */
  pinned: boolean;
  labels: WidgetLabels;
  /** P14: today's open tasks, shown above the notes (absent in snapshots written before). */
  tasks?: WidgetTask[];
  /** All open tasks of today, when more than `tasks` shows. */
  tasksOpen?: number;
  /** Tasks of today already done (for the progress ring widget). */
  tasksDone?: number;
}

/** The snapshot of a signed-out or empty device. */
export function emptySnapshot(now: number, labels: WidgetLabels, space: string): WidgetSnapshot {
  return { version: 2, space, updatedAt: now, notes: [], pinned: false, labels };
}

/** Text of a node (all of its text, one space between blocks). */
function textOf(node: Y.XmlElement): string {
  const parts: string[] = [];
  const walk = (n: Y.XmlElement) => {
    for (const child of n.toArray()) {
      if (child instanceof Y.XmlText) {
        const delta = child.toDelta() as { insert?: unknown }[];
        parts.push(delta.map((op) => (typeof op.insert === "string" ? op.insert : "")).join(""));
      } else if (child instanceof Y.XmlElement && child.nodeName !== "taskList") {
        walk(child); // nested task lists are separate items
      }
    }
  };
  walk(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * The stable key of an element: the Yjs id of the item that created it ("client:clock"). It is the
 * same on every device and stays while the element exists, even when text moves around it.
 */
export function elementKey(el: Y.XmlElement): string | null {
  const item = (el as unknown as { _item: { id: { client: number; clock: number } } | null })._item;
  return item ? `${item.id.client}:${item.id.clock}` : null;
}

function isChecked(el: Y.XmlElement): boolean {
  const checked = el.getAttribute("checked") as unknown;
  return checked === true || checked === "true";
}

function walkTaskItems(doc: Y.Doc, fn: (el: Y.XmlElement) => void): void {
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "taskItem") fn(child);
      walk(child);
    }
  };
  walk(doc.getXmlFragment(DOC_FRAGMENT_NAME));
}

/** The checklist items of a note body, in document order (nested lists included). */
export function taskItems(doc: Y.Doc): { key: string; text: string; checked: boolean }[] {
  const out: { key: string; text: string; checked: boolean }[] = [];
  walkTaskItems(doc, (el) => {
    out.push({ key: elementKey(el) ?? "", text: textOf(el), checked: isChecked(el) });
  });
  return out;
}

/** Whether the checklist item with this key is ticked; null when the note has no such item. */
export function taskItemState(doc: Y.Doc, key: string): boolean | null {
  let state: boolean | null = null;
  walkTaskItems(doc, (el) => {
    if (state === null && elementKey(el) === key) state = isChecked(el);
  });
  return state;
}

/** Ticks or unticks the item with this key in one transaction; false when nothing changed. */
export function setTaskItemChecked(
  doc: Y.Doc,
  key: string,
  checked: boolean,
  origin: unknown = null,
): boolean {
  let target: Y.XmlElement | null = null;
  walkTaskItems(doc, (el) => {
    if (!target && elementKey(el) === key) target = el;
  });
  if (!target) return false;
  const el: Y.XmlElement = target;
  if (isChecked(el) === checked) return false;
  doc.transact(() => el.setAttribute("checked", checked as unknown as string), origin);
  return true;
}

/**
 * Marks the task item with this key done, in one transaction with the given origin. Marking (not
 * toggling) makes a repeated or late tap harmless. Returns false when there is no such open item.
 */
export function checkTaskItem(doc: Y.Doc, key: string, origin: unknown = null): boolean {
  let target: Y.XmlElement | null = null;
  walkTaskItems(doc, (el) => {
    if (!target && elementKey(el) === key && !isChecked(el)) target = el;
  });
  if (!target) return false;
  const el: Y.XmlElement = target;
  doc.transact(() => el.setAttribute("checked", true as unknown as string), origin);
  return true;
}

/**
 * Builds the snapshot from candidate notes (pinned ones, or recent ones) and a loader of their
 * bodies. Recent (unpinned) notes without open items are skipped; pinned ones are shown even when
 * everything is done.
 */
export function buildSnapshot(
  candidates: { id: string; title: string; pinned: boolean }[],
  loadBody: (noteId: string) => Uint8Array[],
  now: number,
  labels: WidgetLabels,
  space: string,
  taskPart: { list: WidgetTask[]; open: number; linked: string[]; done?: number } = {
    list: [],
    open: 0,
    linked: [],
  },
): WidgetSnapshot {
  const notes: WidgetNote[] = [];
  const linked = new Set(taskPart.linked);
  let budget = WIDGET_MAX_ITEMS - taskPart.list.length;
  for (const c of candidates) {
    if (notes.length >= WIDGET_MAX_NOTES) break;
    const doc = new Y.Doc();
    for (const u of loadBody(c.id)) {
      try {
        Y.applyUpdate(doc, u);
      } catch {
        // a damaged stored update: show what can be read
      }
    }
    const items = taskItems(doc).filter((i) => i.text !== "");
    const open = items
      .filter((i) => !i.checked && !linked.has(`${c.id}:${i.key}`))
      .map((i) => ({ key: i.key, text: i.text }));
    if (!c.pinned && open.length === 0) continue;
    const shown = open.slice(0, Math.max(0, budget));
    budget -= shown.length;
    notes.push({
      id: c.id,
      title: c.title,
      open: shown,
      openCount: open.length,
      doneCount: items.length - open.length,
    });
  }
  return {
    version: 2,
    space,
    updatedAt: now,
    notes,
    pinned: candidates.some((c) => c.pinned),
    labels,
    tasks: taskPart.list,
    tasksOpen: taskPart.open,
    tasksDone: taskPart.done,
  };
}
