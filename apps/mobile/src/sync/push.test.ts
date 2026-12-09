import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { ApiClient } from "./api";
import { FakeData } from "./fake-data";
import { FakeServer, errorReply } from "./fake-server";
import { push } from "./push";

const T = Date.UTC(2026, 10, 15, 3);

function setup() {
  const server = new FakeServer();
  server.now = () => T;
  const data = new FakeData(server);
  const api = new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: server.fetch,
    clientVersion: "1.0.0",
    platform: "android",
    accessToken: () => Promise.resolve("token"),
    onUnauthorized: () => Promise.resolve(false),
    allowHttp: false,
    now: () => T,
  });
  const store = new LocalStore(openNodeDb(), { space: "user:u1", now: () => T });
  const sent = () => server.requests.map((r) => `${r.method} ${r.path}`);
  return { server, data, api, store, sent };
}

function textUpdate(text: string): Uint8Array {
  const doc = new Y.Doc();
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, [p]);
  return Y.encodeStateAsUpdate(doc);
}

describe("push", () => {
  it("sends rows in id order and takes the server's versions", async () => {
    const t = setup();
    const f = t.store.createFolder("Work", null);
    const n = t.store.createNote({ folderId: f.id, title: "plan" });
    t.store.updateNote(n.id, { title: "plan v2", tags: ["x"] });
    const out = await push(t.store, t.api);
    expect(out).toEqual({ sent: 2, dropped: 0 });
    expect(t.sent()).toEqual(["POST /v1/folders", "POST /v1/notes"]);
    expect(t.data.notes.get(n.id)).toMatchObject({
      title: "plan v2",
      tags: ["x"],
      folder_id: f.id,
    });
    expect(t.store.pendingOutbox()).toEqual([]);
    expect(t.store.getNote(n.id)!.version).toBe(1);
    expect(t.store.getFolder(f.id)!.version).toBe(1);
  });

  it("superseded: the server's fields are taken", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "mine" });
    await push(t.store, t.api);
    t.data.editNote(n.id, { title: "from the other phone" });
    t.store.updateNote(n.id, { tags: ["work"] });
    await push(t.store, t.api);
    const patch = t.server.requests.at(-1)!;
    expect(patch.method).toBe("PATCH");
    expect(patch.body).toEqual({ base_version: 1, tags: ["work"] });
    expect(t.store.getNote(n.id)).toMatchObject({
      title: "from the other phone",
      tags: ["work"],
      version: 3,
    });
  });

  it("a refusal drops the row, records a warning and re-reads the entity", async () => {
    const t = setup();
    const f = t.store.createFolder("Work", null);
    const n = t.store.createNote({ title: "n" });
    await push(t.store, t.api);
    t.data.folders.get(f.id)!.deleted_at = "2026-11-15T02:00:00Z"; // binned on another phone
    t.store.moveNote(n.id, f.id);
    const out = await push(t.store, t.api);
    expect(out).toEqual({ sent: 0, dropped: 1 });
    expect(t.store.pendingOutbox()).toEqual([]);
    expect(t.store.syncWarnings()).toMatchObject([
      { entity: "note", entityId: n.id, code: "folder_unavailable" },
    ]);
    expect(t.store.getNote(n.id)!.version).toBe(0); // the next pull applies the server's state again
  });

  it("410: the purged note is removed here too", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "n" });
    await push(t.store, t.api);
    t.data.notes.get(n.id)!.purged = true;
    t.store.updateNote(n.id, { title: "edit" });
    t.data.fail("PATCH", /^\/v1\/notes\//, errorReply(410, "note_purged"));
    await push(t.store, t.api);
    expect(t.store.getNote(n.id)).toBeUndefined();
    expect(t.store.syncWarnings()[0]).toMatchObject({ code: "note_purged" });
  });

  it("a network error stops the pass and leaves the row, marked as sent once", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "n" });
    t.server.dropNext = true;
    expect(await push(t.store, t.api)).toEqual({ sent: 0, dropped: 0, stoppedBy: "network" });
    const [row] = t.store.pendingOutbox();
    expect(row).toMatchObject({ entityId: n.id, op: "create" });
    expect(row!.attemptedAt).toBe(T);
    expect(await push(t.store, t.api)).toEqual({ sent: 1, dropped: 0 });
  });

  it("5xx, 429, a dead session and an old app stop the pass", async () => {
    const t = setup();
    t.store.createNote({ title: "n" });
    t.data.fail("POST", /^\/v1\/notes$/, errorReply(503, "internal"));
    expect((await push(t.store, t.api)).stoppedBy).toBe("server");
    t.data.fail("POST", /^\/v1\/notes$/, errorReply(429, "rate_limited"));
    expect((await push(t.store, t.api)).stoppedBy).toBe("server");
    t.data.fail("POST", /^\/v1\/notes$/, errorReply(426, "upgrade_required"));
    expect((await push(t.store, t.api)).stoppedBy).toBe("upgrade");
    t.data.fail("POST", /^\/v1\/notes$/, errorReply(401, "unauthenticated"));
    expect((await push(t.store, t.api)).stoppedBy).toBe("session");
    expect(t.store.pendingOutbox()).toHaveLength(1);
  });

  it("TestLostAnswerReplay: the retry sends the same key and body; the server holds one note", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "once" });
    t.server.dropAnswerNext = true; // the server commits, the answer is lost
    expect((await push(t.store, t.api)).stoppedBy).toBe("network");
    t.store.updateNote(n.id, { title: "once, edited" }); // never folded into the sent create
    expect(await push(t.store, t.api)).toEqual({ sent: 2, dropped: 0 });
    const creates = t.server.requests.filter((r) => r.method === "POST" && r.path === "/v1/notes");
    expect(creates).toHaveLength(2);
    expect(creates[1]!.headers["idempotency-key"]).toBe(creates[0]!.headers["idempotency-key"]);
    expect(creates[1]!.body).toEqual(creates[0]!.body);
    expect(t.data.liveNotes()).toHaveLength(1);
    expect(t.data.notes.get(n.id)!.title).toBe("once, edited");
    expect(t.store.getNote(n.id)!.version).toBe(2);
  });

  it("bodies go only after the note's create succeeded", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "n" });
    t.store.appendBody(n.id, textUpdate("hello"), "hello");
    t.data.fail("POST", /^\/v1\/notes$/, errorReply(500, "internal"));
    await push(t.store, t.api);
    expect(t.sent()).not.toContain(`POST /v1/notes/${n.id}/updates`);
    expect(t.store.unsentCount()).toBe(2);
    await push(t.store, t.api);
    expect(t.sent().slice(-2)).toEqual(["POST /v1/notes", `POST /v1/notes/${n.id}/updates`]);
    expect(t.data.bodies.get(n.id)).toHaveLength(1);
    expect(t.store.unsentCount()).toBe(0);
  });

  it("bodies typed before a delete are sent before the delete", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "n" });
    await push(t.store, t.api);
    t.store.appendBody(n.id, textUpdate("last words"), "last words");
    t.store.deleteNote(n.id);
    await push(t.store, t.api);
    expect(t.sent().slice(-2)).toEqual([
      `POST /v1/notes/${n.id}/updates`,
      `DELETE /v1/notes/${n.id}`,
    ]);
    expect(t.data.notes.get(n.id)!.deleted_at).not.toBeNull();
  });

  it("a body the server refuses (note deleted elsewhere, 410) is marked sent", async () => {
    const t = setup();
    const n = t.store.createNote({ title: "n" });
    await push(t.store, t.api);
    t.data.notes.get(n.id)!.deleted_at = "2026-11-15T02:00:00Z";
    t.store.appendBody(n.id, textUpdate("typed offline"), "typed offline");
    expect(await push(t.store, t.api)).toEqual({ sent: 0, dropped: 0 });
    expect(t.store.unsentCount()).toBe(0);
    const m = t.store.createNote({ title: "m" });
    await push(t.store, t.api);
    t.store.appendBody(m.id, textUpdate("x"), "x");
    t.data.fail("POST", /\/updates$/, errorReply(410, "note_purged"));
    await push(t.store, t.api);
    expect(t.store.unsentCount()).toBe(0);
  });

  it("a fault while taking the answer leaves the row for a retry", () => {
    const t = setup();
    const n = t.store.createNote({ title: "n" });
    const [row] = t.store.pendingOutbox();
    const broken = {
      id: n.id,
      title: "n",
      folder_id: null,
      tags: [],
      version: 1,
      deleted_at: null,
      purge_after: null,
      deleted_with: null,
      created_at: "2026-11-15T03:00:00Z",
      updated_at: "not a time",
      owner_id: "u1",
      access: "owner" as const,
    };
    expect(() => t.store.completeOutbox(row!.id, broken)).toThrow();
    expect(t.store.pendingOutbox()).toHaveLength(1);
    expect(t.store.getNote(n.id)!.version).toBe(0);
  });
});

describe("push and the open note", () => {
  it("leaves the open note's bodies to the live socket", async () => {
    const t = setup();
    const open = t.store.createNote({ title: "open" });
    const other = t.store.createNote({ title: "other" });
    await push(t.store, t.api);
    t.store.appendBody(open.id, textUpdate("typing here"), "typing here");
    t.store.appendBody(other.id, textUpdate("elsewhere"), "elsewhere");
    await push(t.store, t.api, { openNoteId: open.id });
    expect(t.sent()).toContain(`POST /v1/notes/${other.id}/updates`);
    expect(t.sent()).not.toContain(`POST /v1/notes/${open.id}/updates`);
    expect(t.store.unsentCount()).toBe(1);
  });
});

describe("push: a create into a folder binned elsewhere", () => {
  it("is sent again at the top level instead of being dropped", async () => {
    const t = setup();
    const f = t.store.createFolder("Work", null);
    await push(t.store, t.api);
    t.data.folders.get(f.id)!.deleted_at = "2026-11-15T02:00:00Z"; // binned on another phone
    const n = t.store.createNote({ folderId: f.id, title: "made offline" });
    const out = await push(t.store, t.api);
    expect(out.dropped).toBe(0);
    expect(t.data.notes.get(n.id)).toMatchObject({ title: "made offline", folder_id: null });
    expect(t.store.getNote(n.id)).toMatchObject({ folderId: null, version: 1 });
    expect(t.store.pendingOutbox()).toEqual([]);
    expect(t.store.syncWarnings()[0]).toMatchObject({ entityId: n.id, code: "folder_unavailable" });
  });
});
