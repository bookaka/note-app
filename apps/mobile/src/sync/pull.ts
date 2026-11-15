/**
 * Pull: read the change feed from the saved cursor until the server says there is no more, each
 * page applied together with its cursor in one transaction; then fetch the docs the pages queued
 * (a few at a time). A doc leaves the queue only once it is stored, so a failed fetch is retried
 * on the next pass. Errors while reading the feed are thrown (the engine stops the pass); a doc
 * fetch that fails for the network or the server is left for later.
 */
import * as Y from "yjs";
import { base64ToBytes, type components } from "@note/shared";
import type { LocalStore } from "../store";
import { ApiError, SessionEndedError, UpgradeRequiredError, type ApiClient } from "./api";

type ChangeList = components["schemas"]["ChangeList"];
type DocState = components["schemas"]["DocState"];

export interface PullOptions {
  /** The note open in the editor: its body comes over the live socket, not as a doc. */
  openNoteId?: string;
  /** Docs fetched at once (default 3). */
  docConcurrency?: number;
  /** Feed rows per page (default 200, the server's maximum). */
  pageSize?: number;
}

export interface PullResult {
  applied: number;
  docs: number;
  /** Feed rows saying a notice was made (the notices step fetches them). */
  notices: number;
}

export async function pull(
  store: LocalStore,
  api: ApiClient,
  o: PullOptions = {},
): Promise<PullResult> {
  const pageSize = o.pageSize ?? 200;
  let applied = 0;
  let notices = 0;
  for (let more = true; more;) {
    const cursor = store.feedCursor();
    const page = await api.request<ChangeList>(
      "GET",
      `/v1/changes?cursor=${cursor}&limit=${pageSize}`,
    );
    applied += store.applyFeedPage(page.changes, page.next_cursor, o.openNoteId);
    notices += page.changes.filter((c) => c.kind === "notice").length;
    more = page.has_more && page.next_cursor > cursor;
  }
  return { applied, notices, docs: await fetchDocs(store, api, o.docConcurrency ?? 3) };
}

async function fetchDocs(store: LocalStore, api: ApiClient, concurrency: number): Promise<number> {
  const queue = store.docQueue(1000);
  let stored = 0;
  let stop = false;
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined && !stop; id = queue.shift()) {
      try {
        const doc = await api.request<DocState>("GET", `/v1/notes/${encodeURIComponent(id)}/doc`);
        const parts = [...(doc.snapshot ? [doc.snapshot] : []), ...doc.updates].map(base64ToBytes);
        store.storeDoc(id, parts.length > 0 ? Y.mergeUpdates(parts) : null);
        stored++;
      } catch (error) {
        if (error instanceof SessionEndedError || error instanceof UpgradeRequiredError)
          throw error;
        if (error instanceof ApiError && error.status < 500 && error.status !== 429) {
          store.storeDoc(id, null); // deleted, purged or gone: the feed says what it is now
        } else {
          stop = true; // the network or the server: try again on the next pass
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return stored;
}
