import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { LocalStore } from "../store";
import type { Db } from "../store/db";
import { openNodeDb } from "../store/node-db";
import { ApiClient } from "./api";
import { FakeData } from "./fake-data";
import { FakeServer, errorReply } from "./fake-server";
import { pull } from "./pull";

const T = Date.UTC(2026, 10, 15, 3);

function setup(server = new FakeServer(), data = new FakeData(server)) {
  server.now = () => T;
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
  const open = (db: Db) => new LocalStore(db, { space: "user:u1", now: () => T });
  return { server, data, api, open };
}

function textUpdate(text: string): Uint8Array {
  const doc = new Y.Doc();
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, [p]);
  return Y.encodeStateAsUpdate(doc);
}

/** Fills the fake server through its own routes: folders, notes, bodies, edits, a delete. */
async function seed(server: FakeServer, notes: number) {
  const call = (method: string, path: string, body?: unknown) =>
    server.fetch(`https://api.example.test${path}`, {
      method,
      headers: { authorization: "Bearer token" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  await call("POST", "/v1/folders", { id: "f0000000-0000-4000-8000-000000000001", name: "Work" });
  for (let i = 0; i < notes; i++) {
    const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`;
    await call("POST", "/v1/notes", {
      id,
      title: `note ${i}`,
      folder_id: "f0000000-0000-4000-8000-000000000001",
    });
    await call("POST", `/v1/notes/${id}/updates`, {
      update: Buffer.from(textUpdate(`body ${i}`)).toString("base64"),
    });
    if (i % 3 === 0)
      await call("PATCH", `/v1/notes/${id}`, { base_version: 2, title: `note ${i} renamed` });
  }
  await call("DELETE", `/v1/notes/aaaaaaaa-aaaa-4aaa-8aaa-000000000001`);
}

function state(store: LocalStore, db: Db) {
  return {
    notes: db.all(
      "SELECT id, title, folder_id, version, deleted_at, deleted_with FROM notes ORDER BY id",
    ),
    folders: db.all("SELECT id, name, parent_id, version FROM folders ORDER BY id"),
    bodies: db.all(
      "SELECT note_id, count(*) AS n FROM note_bodies GROUP BY note_id ORDER BY note_id",
    ),
    cursor: db.get("SELECT cursor FROM sync_state WHERE space = 'user:u1'"),
    queue: db.all("SELECT note_id FROM doc_queue"),
    search: store.search("body").length,
  };
}

describe("pull", () => {
  it("pages until has_more is false and fetches the docs", async () => {
    const t = setup();
    await seed(t.server, 12);
    const db = openNodeDb();
    const store = t.open(db);
    const out = await pull(store, t.api, { pageSize: 10 });
    const pages = t.server.requests.filter((r) => r.path === "/v1/changes");
    expect(pages).toHaveLength(3); // 30 rows, 10 per page
    expect(out.docs).toBe(11); // every live note; the deleted one has no doc to fetch
    expect(store.listNotes({ kind: "all" })).toHaveLength(11);
    expect(store.getNote("aaaaaaaa-aaaa-4aaa-8aaa-000000000003")!.title).toBe("note 3 renamed");
    expect(store.search("body 7").map((h) => h.note.id)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-000000000007",
    ]);
    expect(store.listTrash()).toHaveLength(1);
    expect(state(store, db).queue).toEqual([]);
    expect(store.pendingOutbox()).toEqual([]);
    // A second pass asks from the saved cursor and applies nothing.
    expect(await pull(store, t.api, { pageSize: 10 })).toEqual({ applied: 0, docs: 0, notices: 0 });
  });

  it("TestKilledMidFeedResumes: a kill after page 2 of 5 resumes from the saved cursor", async () => {
    const reference = setup();
    await seed(reference.server, 7);
    const refDb = openNodeDb();
    const refStore = reference.open(refDb);
    await pull(refStore, reference.api, { pageSize: 4 }); // 19 rows: 5 pages

    const t = setup();
    await seed(t.server, 7);
    const db = openNodeDb();
    let pages = 0;
    const realFetch = t.server.fetch;
    const killing: typeof realFetch = (url, init) => {
      if (url.includes("/v1/changes") && ++pages === 3) return Promise.reject(new Error("killed"));
      return realFetch(url, init);
    };
    const killedApi = new ApiClient({
      baseUrl: "https://api.example.test",
      fetch: killing,
      clientVersion: "1.0.0",
      platform: "android",
      accessToken: () => Promise.resolve("token"),
      onUnauthorized: () => Promise.resolve(false),
      allowHttp: false,
      now: () => T,
    });
    await expect(pull(t.open(db), killedApi, { pageSize: 4 })).rejects.toThrow();
    const saved = db.get<{ cursor: number }>(
      "SELECT cursor FROM sync_state WHERE space = 'user:u1'",
    )!.cursor;
    expect(saved).toBe(8); // two pages of 4 rows
    const reopened = t.open(db); // the app starts again
    await pull(reopened, t.api, { pageSize: 4 });
    const asked = t.server.requests
      .filter((r) => r.path === "/v1/changes")
      .map((r) => r.query.get("cursor"));
    expect(asked.slice(0, 3)).toEqual(["0", "4", "8"]); // the resumed run starts at 8
    expect(state(reopened, db)).toEqual(state(refStore, refDb));
  });

  it("purged rows remove the entity", async () => {
    const t = setup();
    await seed(t.server, 2);
    const db = openNodeDb();
    const store = t.open(db);
    await pull(store, t.api);
    await t.server.fetch(
      "https://api.example.test/v1/notes/aaaaaaaa-aaaa-4aaa-8aaa-000000000000/permanent",
      {
        method: "DELETE",
        headers: {},
      },
    );
    await t.server.fetch(
      "https://api.example.test/v1/folders/f0000000-0000-4000-8000-000000000001/permanent",
      {
        method: "DELETE",
        headers: {},
      },
    );
    await pull(store, t.api);
    expect(store.getNote("aaaaaaaa-aaaa-4aaa-8aaa-000000000000")).toBeUndefined();
    expect(store.folderTree()).toEqual([]);
  });

  it("a failed doc fetch stays queued and is retried on the next pass", async () => {
    const t = setup();
    await seed(t.server, 1);
    const db = openNodeDb();
    const store = t.open(db);
    t.data.fail("GET", /\/doc$/, errorReply(503, "internal"));
    const first = await pull(store, t.api);
    expect(first.docs).toBe(0);
    expect(db.all("SELECT note_id FROM doc_queue")).toHaveLength(1);
    const second = await pull(store, t.api);
    expect(second.docs).toBe(1);
    expect(db.all("SELECT note_id FROM doc_queue")).toEqual([]);
    expect(store.search("body 0")).toHaveLength(1);
  });

  it("does not queue the open note's doc, and a repeated doc adds no body row", async () => {
    const t = setup();
    await seed(t.server, 3);
    const db = openNodeDb();
    const store = t.open(db);
    const out = await pull(store, t.api, { openNoteId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000000" });
    expect(out.docs).toBe(1);
    const rows = () => db.get<{ n: number }>("SELECT count(*) AS n FROM note_bodies")!.n;
    const before = rows();
    // The same content again (a newer metadata version, nothing new in the body).
    t.data.editNote("aaaaaaaa-aaaa-4aaa-8aaa-000000000002", { title: "renamed again" });
    await pull(store, t.api);
    expect(rows()).toBe(before);
  });
});
