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
