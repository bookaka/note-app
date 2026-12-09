import { describe, expect, it } from "vitest";
import type { StoreContext } from "./context";
import { recordOutbox } from "./outbox";
import { applyFeedPage, syncWarnings, type FeedChange } from "./sync-store";
import { getNote } from "./notes";
import { applyRemoteNote, type RemoteNote } from "./remote";
import { makeTestStoreContext } from "./test-support";

const N = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ME = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";

function account(): StoreContext {
  return { ...makeTestStoreContext(() => Date.UTC(2026, 10, 20, 3)), space: `user:${ME}` };
}

function shared(o: Partial<RemoteNote> = {}): RemoteNote {
  return {
    id: N,
    title: "Their plan",
    folder_id: null,
    tags: ["q4"],
    version: 3,
    deleted_at: null,
    purge_after: null,
    deleted_with: null,
    created_at: "2026-11-20T01:00:00Z",
    updated_at: "2026-11-20T02:00:00Z",
    owner_id: OWNER,
    access: "shared",
    ...o,
  };
}

const row = (kind: FeedChange["kind"], seq: number, note?: RemoteNote): FeedChange => ({
  seq,
  entity: "note",
  kind,
  note_id: N,
  version: note?.version ?? 3,
  note: note ?? null,
});

describe("notes shared with this account (P4)", () => {
  it("are stored as shared, at the top level", () => {
    const ctx = account();
    expect(applyRemoteNote(ctx, shared())).toBe(true);
    const n = getNote(ctx, N);
    expect(n?.shared).toBe(true);
    expect(n?.folderId).toBeNull();
  });

  it("leave the device with their queued edits when access ends, with a warning", () => {
    const ctx = account();
    applyFeedPage(ctx, [row("upsert", 1, shared())], 1);
    ctx.db.run("INSERT INTO note_bodies (note_id, data, pending) VALUES (?, x'01', 1)", N);
    recordOutbox(ctx, "note", N, "update", { title: "mine" });
    expect(applyFeedPage(ctx, [row("revoked", 2)], 2)).toBe(1);
    expect(getNote(ctx, N)).toBeUndefined();
    expect(ctx.db.all("SELECT * FROM note_bodies WHERE note_id = ?", N)).toEqual([]);
    expect(ctx.db.all("SELECT * FROM outbox WHERE entity_id = ?", N)).toEqual([]);
    expect(syncWarnings(ctx).map((w) => w.code)).toEqual(["share_ended"]);
  });

  it("never remove a note this account owns, whatever the feed says", () => {
    const ctx = account();
    applyRemoteNote(ctx, shared({ owner_id: ME, access: "owner" }));
    expect(applyFeedPage(ctx, [row("revoked", 1)], 1)).toBe(0);
    expect(getNote(ctx, N)).toBeDefined();
    expect(syncWarnings(ctx)).toEqual([]);
  });

  it("disappear when the owner deletes them (not into this account's trash) and come back on restore", () => {
    const ctx = account();
    applyFeedPage(ctx, [row("upsert", 1, shared())], 1);
    const binned = shared({
      version: 4,
      deleted_at: "2026-11-20T03:00:00Z",
      purge_after: "2026-12-20T03:00:00Z",
    });
    applyFeedPage(ctx, [row("tombstone", 2, binned)], 2);
    expect(getNote(ctx, N)).toBeUndefined();
    applyFeedPage(ctx, [row("upsert", 3, shared({ version: 5 }))], 3);
    expect(getNote(ctx, N)?.shared).toBe(true);
  });
});
