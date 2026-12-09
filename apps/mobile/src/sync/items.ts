/**
 * Syncing a person's own items between their devices (P12): reminders, pins and templates. Each
 * sync pass sends the queued changes (the last write to reach the server wins), then reads what
 * changed since this space's cursor. An item the server refuses for good (400) is dropped; any
 * other failure stops the pass and is retried next time.
 */
import type { components } from "@note/shared";
import type { LocalStore } from "../store";
import { ApiError, type ApiClient } from "./api";

type Page = components["schemas"]["UserItemPage"];

const SEND_BATCH = 50;
const MAX_PAGES = 20;

export class ItemSync {
  constructor(
    private readonly store: LocalStore,
    private readonly api: ApiClient,
  ) {}

  /** One pass; returns how many items were sent and how many received changed something. */
  async run(): Promise<{ sent: number; applied: number }> {
    let sent = 0;
    for (const q of this.store.queuedItems(SEND_BATCH)) {
      const path = `/v1/me/items/${q.kind}/${encodeURIComponent(q.id)}`;
      try {
        if (q.data) await this.api.request("PUT", path, { body: { data: q.data } });
        else await this.api.request("DELETE", path);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 400)) throw error;
        // never acceptable (for example a newer kind the server does not know): drop it
      }
      this.store.ackItem(q.kind, q.id, q.rev);
      sent++;
    }
    let applied = 0;
    let cursor = this.store.itemCursor();
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await this.api.request<Page>("GET", `/v1/me/items?after=${cursor}`);
      applied += this.store.applyRemoteItems(
        page.items.map((it) => ({
          kind: it.kind,
          id: it.id,
          data: (it.data ?? null) as Record<string, unknown> | null,
          deleted: it.deleted,
        })),
      );
      cursor = page.next_after;
      this.store.setItemCursor(cursor);
      if (!page.has_more) break;
    }
    return { sent, applied };
  }
}
