import { describe, expect, it } from "vitest";
import { LocalStore } from "../store";
import { AttachmentTooLargeError, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from "../store/attachments";
import { openNodeDb } from "../store/node-db";
import { ApiClient } from "./api";
import { FakeServer } from "./fake-server";
import { AttachmentSync, TransferFailedError, type Transfer } from "./attachments";

const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

function setup(o: { status?: number[]; offline?: boolean; token?: string | null } = {}) {
  const db = openNodeDb();
  const store = new LocalStore(db, { space: "user:u1" });
  const api = new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: new FakeServer().fetch,
    clientVersion: "1.0.0",
    platform: "android",
    accessToken: () => Promise.resolve("t"),
    onUnauthorized: () => Promise.resolve(false),
    allowHttp: false,
  });
  const statuses = [...(o.status ?? [])];
  const calls: { kind: string; url: string; file: string; auth: string | undefined }[] = [];
  let refreshed = 0;
  const transfer: Transfer = {
    upload: (url, file, h) => {
      calls.push({ kind: "up", url, file, auth: h.Authorization });
      if (o.offline) return Promise.reject(new Error("offline"));
      const status = statuses.shift() ?? 201;
      return Promise.resolve({
        status,
        body:
          status >= 400
            ? JSON.stringify({ error: { code: status === 409 ? "quota_exceeded" : "x" } })
            : "{}",
      });
    },
    download: (url, to, h) => {
      calls.push({ kind: "down", url, file: to, auth: h.Authorization });
      if (o.offline) return Promise.reject(new Error("offline"));
      return Promise.resolve({ status: statuses.shift() ?? 200 });
    },
  };
  let token = o.token === undefined ? "token-1" : o.token;
  const sync = new AttachmentSync({
    store,
    api,
    accessToken: () => Promise.resolve(token),
    refresh: () => {
      refreshed++;
      token = "token-2";
      return Promise.resolve(true);
    },
    transfer,
    cacheDir: "file:///cache/att/",
  });
  return { store, db, sync, calls, refreshed: () => refreshed };
}

function noteOnServer(t: { store: LocalStore; db: ReturnType<typeof openNodeDb> }) {
  const n = t.store.createNote({ title: "with media" });
  t.db.run("UPDATE notes SET version = 1 WHERE id = ?", n.id);
  return n.id;
}

describe("attachments on this device (P6)", () => {
  it("refuses an image over 10 MB and a file over 25 MB before keeping anything", () => {
    const t0 = setup();
    const { store } = t0;
    const note = noteOnServer(t0);
    const base = { noteId: note, name: "x", localUri: "file:///x" };
    expect(() =>
      store.addAttachment({ ...base, id: A1, kind: "image", size: MAX_IMAGE_BYTES + 1 }),
    ).toThrow(AttachmentTooLargeError);
    expect(() =>
      store.addAttachment({ ...base, id: A1, kind: "file", size: MAX_FILE_BYTES + 1 }),
    ).toThrow(AttachmentTooLargeError);
    expect(
      store.addAttachment({ ...base, id: A1, kind: "file", size: MAX_IMAGE_BYTES + 1 }).state,
    ).toBe("pending");
  });

  it("uploads only once the note is on the server, with the token and the file name", async () => {
    const t = setup();
    const local = t.store.createNote({ title: "not synced yet" });
    t.store.addAttachment({
      id: A1,
      noteId: local.id,
      kind: "image",
      name: "a b.jpg",
      size: 10,
      localUri: "file:///a",
    });
    expect(await t.sync.uploadPending()).toBe(0);
    expect(t.calls).toHaveLength(0);
    t.db.run("UPDATE notes SET version = 1 WHERE id = ?", local.id);
    expect(await t.sync.uploadPending()).toBe(1);
    expect(t.calls[0]).toEqual({
      kind: "up",
      url: `https://api.example.test/v1/notes/${local.id}/attachments/${A1}?name=a%20b.jpg`,
      file: "file:///a",
      auth: "Bearer token-1",
    });
    expect(t.store.getAttachment(local.id, A1)?.state).toBe("uploaded");
    expect(await t.sync.uploadPending()).toBe(0);
  });

  it("stays pending offline and on server errors; drops what can never be sent, with a warning", async () => {
    const off = setup({ offline: true });
    const n1 = noteOnServer(off);
    off.store.addAttachment({
      id: A1,
      noteId: n1,
      kind: "file",
      name: "f",
      size: 1,
      localUri: "file:///f",
    });
    expect(await off.sync.uploadPending()).toBe(0);
    expect(off.store.getAttachment(n1, A1)?.state).toBe("pending");

    const t = setup({ status: [503, 409] });
    const n = noteOnServer(t);
    t.store.addAttachment({
      id: A1,
      noteId: n,
      kind: "file",
      name: "f",
      size: 1,
      localUri: "file:///f",
    });
    await t.sync.uploadPending();
    expect(t.store.getAttachment(n, A1)?.state).toBe("pending");
    await t.sync.uploadPending();
    expect(t.store.getAttachment(n, A1)).toBeUndefined();
    expect(t.store.syncWarnings().map((w) => w.code)).toEqual(["quota_exceeded"]);
  });

  it("refreshes the token once on a 401", async () => {
    const t = setup({ status: [401, 201] });
    const n = noteOnServer(t);
    t.store.addAttachment({
      id: A1,
      noteId: n,
      kind: "image",
      name: "",
      size: 1,
      localUri: "file:///i",
    });
    expect(await t.sync.uploadPending()).toBe(1);
    expect(t.refreshed()).toBe(1);
    expect(t.calls.map((c) => c.auth)).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  it("downloads an attachment it has not got into the cache, once", async () => {
    const t = setup();
    const n = noteOnServer(t);
    const a = await t.sync.localFile(n, A2, { kind: "file", name: "report.pdf" });
    expect(a.localUri).toBe(`file:///cache/att/${n}-${A2}`);
    expect(a.name).toBe("report.pdf");
    await t.sync.localFile(n, A2);
    expect(t.calls.filter((c) => c.kind === "down")).toHaveLength(1);
    // Its own uploads are never downloaded.
    t.store.addAttachment({
      id: A1,
      noteId: n,
      kind: "image",
      name: "",
      size: 1,
      localUri: "file:///mine",
    });
    expect((await t.sync.localFile(n, A1)).localUri).toBe("file:///mine");
    expect(t.calls.filter((c) => c.kind === "down")).toHaveLength(1);
  });

  it("says when a download cannot happen now", async () => {
    const off = setup({ offline: true });
    await expect(off.sync.localFile(noteOnServer(off), A2)).rejects.toBeInstanceOf(
      TransferFailedError,
    );
    const gone = setup({ status: [404] });
    await expect(gone.sync.localFile(noteOnServer(gone), A2)).rejects.toBeInstanceOf(
      TransferFailedError,
    );
    const signedOut = setup({ token: null });
    await expect(signedOut.sync.localFile(noteOnServer(signedOut), A2)).rejects.toBeInstanceOf(
      TransferFailedError,
    );
  });

  it("rows leave with their note", () => {
    const t0 = setup();
    const { store } = t0;
    const n = noteOnServer(t0);
    store.addAttachment({
      id: A1,
      noteId: n,
      kind: "image",
      name: "",
      size: 1,
      localUri: "file:///i",
    });
    store.removePurged("note", n);
    expect(store.getAttachment(n, A1)).toBeUndefined();
    expect(store.referencedFiles().size).toBe(0);
  });
});
