/**
 * Version history (P10): fetching a note's saved versions and restoring one. Restoring replaces the
 * note's text with the version's, as one local edit in the open editor's document: it is shown,
 * stored and synced like typing, and it can be undone by restoring the version before it.
 */
import * as Y from "yjs";
import { base64ToBytes, DOC_FRAGMENT_NAME, type components } from "@note/shared";
import { plainText } from "./note-text";
import type { ApiClient } from "./sync/api";

export type NoteVersion = components["schemas"]["Version"];

export class VersionsClient {
  constructor(private readonly api: ApiClient) {}

  async list(noteId: string): Promise<NoteVersion[]> {
    const res = await this.api.request<components["schemas"]["VersionList"]>(
      "GET",
      `/v1/notes/${encodeURIComponent(noteId)}/versions`,
    );
    return res.items;
  }

  async state(noteId: string, versionId: number): Promise<Uint8Array> {
    const res = await this.api.request<components["schemas"]["VersionState"]>(
      "GET",
      `/v1/notes/${encodeURIComponent(noteId)}/versions/${versionId}`,
    );
    return base64ToBytes(res.state);
  }
}

/** The plain text of a version (for its preview). */
export function versionText(state: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return plainText(doc);
}

/** The plain text of a body kept as a list of updates (what the store holds for an open note). */
export function bodyText(updates: Uint8Array[]): string {
  const doc = new Y.Doc();
  for (const u of updates) Y.applyUpdate(doc, u);
  return plainText(doc);
}

export interface DiffLine {
  /** "del": in the current text but not in the version; "add": in the version only. */
  kind: "same" | "add" | "del";
  text: string;
}

/** Past this many lines on a side the comparison is not tried (a long note is shown as a whole). */
const DIFF_MAX_LINES = 1500;

/**
 * What restoring a version would change, line by line: the lines only the current text has ("del"),
 * the lines only the version has ("add"), and the lines both have ("same"), in reading order.
 */
export function diffLines(current: string, version: string): DiffLine[] {
  if (current === version) {
    return current === ""
      ? []
      : current.split("\n").map((text): DiffLine => ({ kind: "same", text }));
  }
  const a = current === "" ? [] : current.split("\n");
  const b = version === "" ? [] : version.split("\n");
  // the lines both texts start and end with need no comparing (and make a long note affordable)
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const same = (lines: string[]): DiffLine[] => lines.map((text) => ({ kind: "same", text }));
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  return [...same(a.slice(0, head)), ...diffMiddle(midA, midB), ...same(a.slice(a.length - tail))];
}

function diffMiddle(a: string[], b: string[]): DiffLine[] {
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) {
    return [
      ...a.map((text): DiffLine => ({ kind: "del", text })),
      ...b.map((text): DiffLine => ({ kind: "add", text })),
    ];
  }
  // longest common subsequence of lines
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ kind: "del", text: a[i++]! });
    } else {
      out.push({ kind: "add", text: b[j++]! });
    }
  }
  while (i < n) out.push({ kind: "del", text: a[i++]! });
  while (j < m) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** True when the version differs from the current text. */
export function hasChanges(lines: DiffLine[]): boolean {
  return lines.some((l) => l.kind !== "same");
}

/**
 * Replaces doc's text with the version's, in one transaction with the given origin. Every element
 * is copied (never moved between documents), so the version's document is left as it was.
 */
export function replaceWithVersion(doc: Y.Doc, state: Uint8Array, origin: unknown): void {
  const old = new Y.Doc();
  Y.applyUpdate(old, state);
  const source = old.getXmlFragment(DOC_FRAGMENT_NAME);
  const target = doc.getXmlFragment(DOC_FRAGMENT_NAME);
  doc.transact(() => {
    target.delete(0, target.length);
    target.insert(
      0,
      source.toArray().map((node) => node.clone() as Y.XmlElement | Y.XmlText),
    );
  }, origin);
}

/**
 * The same replacement made on the stored body, for when the note's editor is no longer open (an Undo
 * tapped after leaving the note): the change is appended to the body like any other edit and synced.
 */
export function restoreStored(
  store: {
    loadBody(noteId: string): Uint8Array[];
    appendBody(noteId: string, update: Uint8Array, text: string): void;
  },
  noteId: string,
  state: Uint8Array,
): void {
  const doc = new Y.Doc();
  for (const u of store.loadBody(noteId)) Y.applyUpdate(doc, u);
  const updates: Uint8Array[] = [];
  doc.on("update", (u: Uint8Array) => updates.push(u));
  replaceWithVersion(doc, state, "restore");
  if (updates.length > 0) store.appendBody(noteId, Y.mergeUpdates(updates), plainText(doc));
}

type RestoreListener = (state: Uint8Array) => void;
const listeners = new Map<string, Set<RestoreListener>>();

/** The open note screen listens for restores of its note (returns the function that stops). */
export function onRestore(noteId: string, fn: RestoreListener): () => void {
  let set = listeners.get(noteId);
  if (!set) listeners.set(noteId, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) listeners.delete(noteId);
  };
}

/** Asks the open note screen to restore a version; false when that note is not open. */
export function requestRestore(noteId: string, state: Uint8Array): boolean {
  const set = listeners.get(noteId);
  if (!set || set.size === 0) return false;
  for (const fn of set) fn(state);
  return true;
}
