import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "../note-text";
import { appendBody, loadBody } from "./bodies";
import type { StoreContext } from "./context";
import { folderTree } from "./folders";
import { getNote, listNotes, updateNote } from "./notes";
import { pendingOutbox } from "./outbox";
import {
  applyRemoteFolder,
  applyRemoteNote,
  removePurged,
  storeRemoteBody,
  type RemoteFolder,
  type RemoteNote,
} from "./remote";
import { search } from "./search";
import { makeTestStoreContext } from "./test-support";
import { listTrash } from "./trash";

const N1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const F1 = "f0000000-0000-4000-8000-00000000000a";
const F2 = "f0000000-0000-4000-8000-00000000000b";

function account(): StoreContext {
  return { ...makeTestStoreContext(() => Date.UTC(2026, 10, 15, 3)), space: "user:u1" };
}

function note(o: Partial<RemoteNote> = {}): RemoteNote {
  return {
    id: N1,
    title: "Remote",
    folder_id: null,
    tags: [],
    version: 1,
    deleted_at: null,
    purge_after: null,
    deleted_with: null,
    created_at: "2026-11-14T18:00:00Z",
    updated_at: "2026-11-14T18:30:00Z",
    owner_id: "u1",
    access: "owner",
    ...o,
  };
}

function folder(o: Partial<RemoteFolder> = {}): RemoteFolder {
  return {
    id: F1,
    name: "Work",
    parent_id: null,
    version: 1,
    deleted_at: null,
    purge_after: null,
    deleted_with: null,
    created_at: "2026-11-14T18:00:00Z",
    updated_at: "2026-11-14T18:00:00Z",
    ...o,
  };
}

/** A Yjs update that writes one paragraph of text, on top of `base` if given. */
function textUpdate(text: string, base?: Uint8Array[]): Uint8Array {
  const doc = new Y.Doc();
  for (const u of base ?? []) Y.applyUpdate(doc, u);
  const before = Y.encodeStateVector(doc);
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  const frag = doc.getXmlFragment(DOC_FRAGMENT_NAME);
  frag.insert(frag.length, [p]);
  return Y.encodeStateAsUpdate(doc, before);
}

describe("applyRemoteNote", () => {
  it("stores server times as UTC ms and never writes an outbox row", () => {
    const ctx = account();
    applyRemoteNote(ctx, note());
    const n = getNote(ctx, N1)!;
    expect(n.updatedAt).toBe(Date.UTC(2026, 10, 14, 18, 30));
    expect(n.createdAt).toBe(Date.UTC(2026, 10, 14, 18, 0));
    expect(n.version).toBe(1);
    expect(pendingOutbox(ctx)).toEqual([]);
    expect(search(ctx, "remote").map((h) => h.note.id)).toEqual([N1]);
  });

  it("skips a version that is not newer", () => {
    const ctx = account();
    applyRemoteNote(ctx, note({ version: 3, title: "three" }));
    applyRemoteNote(ctx, note({ version: 2, title: "two" }));
    applyRemoteNote(ctx, note({ version: 3, title: "three again" }));
    expect(getNote(ctx, N1)!.title).toBe("three");
    applyRemoteNote(ctx, note({ version: 4, title: "four" }));
    expect(getNote(ctx, N1)!.title).toBe("four");
  });

  it("skips a note with an unsent outbox row", () => {
    const ctx = account();
    applyRemoteNote(ctx, note({ version: 1, title: "server" }));
    updateNote(ctx, N1, { title: "mine, not sent yet" });
    applyRemoteNote(ctx, note({ version: 2, title: "server 2" }));
    expect(getNote(ctx, N1)!.title).toBe("mine, not sent yet");
  });

  it("a note whose folder is not known yet shows at the top level until the folder arrives", () => {
    const ctx = account();
    applyRemoteNote(ctx, note({ folder_id: F1 }));
    expect(getNote(ctx, N1)!.folderId).toBeNull();
    expect(listNotes(ctx, { kind: "folder", id: null }).map((n) => n.id)).toEqual([N1]);
    applyRemoteFolder(ctx, folder());
    expect(getNote(ctx, N1)!.folderId).toBe(F1);
    expect(listNotes(ctx, { kind: "folder", id: F1 }).map((n) => n.id)).toEqual([N1]);
    // A later version that moves it to the top forgets the folder it waited for.
    applyRemoteNote(ctx, note({ version: 2, folder_id: F2 }));
    applyRemoteNote(ctx, note({ version: 3, folder_id: null }));
    applyRemoteFolder(ctx, folder({ id: F2, name: "Late" }));
    expect(getNote(ctx, N1)!.folderId).toBeNull();
  });

  it("a remote delete with deleted_with shows the branch as one trash item", () => {
    const ctx = account();
    applyRemoteFolder(ctx, folder());
    applyRemoteFolder(ctx, folder({ id: F2, name: "Sub", parent_id: F1 }));
    applyRemoteNote(ctx, note({ folder_id: F2 }));
    const binned = {
      deleted_at: "2026-11-15T02:00:00Z",
      purge_after: "2026-12-15T02:00:00Z",
      deleted_with: F1,
    };
    applyRemoteNote(ctx, note({ version: 2, folder_id: F2, ...binned }));
    applyRemoteFolder(ctx, folder({ id: F2, name: "Sub", parent_id: F1, version: 2, ...binned }));
    applyRemoteFolder(ctx, folder({ version: 2, ...binned }));
    const trash = listTrash(ctx);
    expect(trash).toHaveLength(1);
    expect(trash[0]).toMatchObject({ kind: "folder", id: F1 });
    expect(folderTree(ctx)).toEqual([]);
  });
});

describe("applyRemoteFolder", () => {
  it("a remote rename renames the folder in the tree", () => {
    const ctx = account();
    applyRemoteFolder(ctx, folder());
    applyRemoteFolder(ctx, folder({ version: 2, name: "Renamed" }));
    expect(folderTree(ctx).map((f) => f.name)).toEqual(["Renamed"]);
    expect(pendingOutbox(ctx)).toEqual([]);
  });

  it("a subfolder that arrives before its parent waits for it", () => {
    const ctx = account();
    applyRemoteFolder(ctx, folder({ id: F2, name: "Sub", parent_id: F1 }));
    expect(folderTree(ctx).map((f) => f.name)).toEqual(["Sub"]);
    applyRemoteFolder(ctx, folder());
    const tree = folderTree(ctx);
    expect(tree.map((f) => f.name)).toEqual(["Work"]);
    expect(tree[0]!.children.map((f) => f.name)).toEqual(["Sub"]);
  });
});

describe("removePurged", () => {
  it("removes a purged note with its body and search row, and a folder lets go of its rows", () => {
    const ctx = account();
    applyRemoteFolder(ctx, folder());
    applyRemoteNote(ctx, note({ folder_id: F1 }));
    storeRemoteBody(ctx, N1, textUpdate("body words"));
    removePurged(ctx, "folder", F1);
    expect(getNote(ctx, N1)!.folderId).toBeNull();
    expect(folderTree(ctx)).toEqual([]);
    removePurged(ctx, "note", N1);
    expect(getNote(ctx, N1)).toBeUndefined();
    expect(loadBody(ctx, N1)).toEqual([]);
    expect(search(ctx, "body")).toEqual([]);
  });
});

describe("storeRemoteBody", () => {
  it("stores the body as sent and refreshes text and search", () => {
    const ctx = account();
    applyRemoteNote(ctx, note());
    storeRemoteBody(ctx, N1, textUpdate("hello from the server"));
    expect(ctx.db.all("SELECT pending FROM note_bodies WHERE note_id = ?", N1)).toEqual([
      { pending: 0 },
    ]);
    expect(search(ctx, "server").map((h) => h.note.id)).toEqual([N1]);
    expect(pendingOutbox(ctx)).toEqual([]);
  });

  it("merges with a local unsent edit: both texts are present", () => {
    const ctx = account();
    applyRemoteNote(ctx, note());
    const local = textUpdate("typed on this phone");
    appendBody(ctx, N1, local, "typed on this phone");
    storeRemoteBody(ctx, N1, textUpdate("typed on the other phone"));
    const doc = new Y.Doc();
    for (const u of loadBody(ctx, N1)) Y.applyUpdate(doc, u);
    const text = plainText(doc);
    expect(text).toContain("typed on this phone");
    expect(text).toContain("typed on the other phone");
    expect(search(ctx, "other phone").map((h) => h.note.id)).toEqual([N1]);
    expect(ctx.db.all("SELECT pending FROM note_bodies WHERE note_id = ? ORDER BY id", N1)).toEqual(
      [{ pending: 1 }, { pending: 0 }],
    );
  });
});

describe("storeRemoteBody and deletions", () => {
  it("stores a remote update that only deletes text, and skips one that brings nothing", () => {
    const ctx = account();
    applyRemoteNote(ctx, note());
    const first = textUpdate("delete these words");
    expect(storeRemoteBody(ctx, N1, first)).toBe(true);
    expect(storeRemoteBody(ctx, N1, first)).toBe(false); // the same again: no new row
    const other = new Y.Doc();
    Y.applyUpdate(other, first);
    const sv = Y.encodeStateVector(other);
    const frag = other.getXmlFragment(DOC_FRAGMENT_NAME);
    frag.delete(0, frag.length);
    expect(Y.encodeStateVector(other)).toEqual(sv); // a deletion leaves the state vector as it was
    expect(storeRemoteBody(ctx, N1, Y.encodeStateAsUpdate(other))).toBe(true);
    expect(search(ctx, "delete these")).toEqual([]);
  });
});
