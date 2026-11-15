import { afterEach, describe, expect, it } from "vitest";
import type { Db, SqlValue } from "../../store/db";
import { openNodeDb } from "../../store/node-db";
import { UpgradeRequiredError } from "../api";
import { fetchNotices } from "../notices";
import { env, makeDevice, stopAll, type, type Device } from "./harness";

const open: Device[] = [];
async function device(name: string, o: Parameters<typeof makeDevice>[1] = {}) {
  const d = await makeDevice(name, o);
  open.push(d);
  return d;
}
afterEach(() => {
  stopAll(...open);
  open.length = 0;
});

const unique = (label: string) => `${label} ${Math.random().toString(36).slice(2, 8)}`;

describe("more devices against the real server", () => {
  it("five devices edit at once: all converge, nothing lost (R2.AC2)", async () => {
    const devices = await Promise.all([1, 2, 3, 4, 5].map((i) => device(`D${i}`)));
    const [first] = devices;
    const n = first!.store.createNote({ title: unique("five") });
    await first!.sync();
    await Promise.all(devices.map((d) => d.sync()));
    devices.forEach((d) => type(d, n.id, `line from ${d.name}`));
    await Promise.all(devices.map((d) => d.sync())); // all push at once
    for (let round = 0; round < 2; round++) await Promise.all(devices.map((d) => d.sync()));
    for (const d of devices) {
      for (const other of devices)
        expect(d.text(n.id), `${d.name} has ${other.name}`).toContain(`line from ${other.name}`);
      expect(d.store.unsentCount(), d.name).toBe(0);
    }
  });

  it("guest notes are uploaded only after yes, and stay local after no (R7.AC6)", async () => {
    const a = await device("A", { signIn: false });
    const guest = a.store.createNote({ title: unique("made as a guest") });
    await a.session.signIn(env.email, env.password);
    await a.sync(); // the user said no: nothing of the guest space is sent
    const b = await device("B");
    await b.sync();
    expect(b.store.getNote(guest.id)).toBeUndefined();
    expect(a.store.spaceCounts("guest").notes).toBe(1);
    expect(a.store.adoptGuest(a.store.space)).toBe(1); // later: "Upload notes made before sign-in"
    await a.sync();
    await b.sync();
    expect(b.store.getNote(guest.id)?.title).toBe(a.store.getNote(guest.id)?.title);
  });

  it("sign-out wipes the space; the next sign-in pulls it back", async () => {
    const a = await device("A");
    const n = a.store.createNote({ title: unique("comes back") });
    type(a, n.id, "and its body");
    await a.sync();
    const space = a.store.space;
    const title = a.store.getNote(n.id)!.title;
    await a.session.signOut();
    expect(a.store.spaceCounts(space)).toEqual({ notes: 0, folders: 0 });
    await a.session.signIn(env.email, env.password);
    await a.sync();
    expect(a.store.getNote(n.id)?.title).toBe(title);
    expect(a.text(n.id)).toContain("and its body");
  });

  it("killed between the server's answer and completeOutbox: the restart sends nothing twice (R7.AC3)", async () => {
    const inner = openNodeDb();
    let killed = false;
    const dying: Db = {
      ...inner,
      run(sql: string, ...params: SqlValue[]) {
        if (!killed && sql.startsWith("DELETE FROM outbox WHERE id = ?")) {
          killed = true;
          throw new Error("killed");
        }
        return inner.run(sql, ...params);
      },
      tx: <T>(fn: () => T) => inner.tx(fn),
    };
    const a = await device("A", { db: dying });
    const title = unique("exactly once");
    const n = a.store.createNote({ title });
    await a.sync();
    expect(killed).toBe(true);
    expect(a.store.pendingOutbox()).toHaveLength(1); // the server has it; this device does not know
    const again = await device("A again", { db: inner }); // the app starts again on the same file
    await again.sync();
    expect(again.store.pendingOutbox()).toEqual([]);
    expect(again.store.getNote(n.id)?.version).toBeGreaterThan(0);
    const b = await device("B");
    await b.sync();
    expect(b.store.listNotes({ kind: "all" }).filter((x) => x.title === title)).toHaveLength(1);
  });

  it("an offline edit to a note deleted elsewhere: a recovered copy and a notice; the note stays deleted (R7.AC5)", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("deleted elsewhere") });
    type(a, n.id, "the original text");
    await a.sync();
    await b.sync();
    b.online = false;
    type(b, n.id, "typed on B while offline");
    a.store.deleteNote(n.id);
    await a.sync();
    b.online = true;
    await b.sync();
    await b.sync();
    expect(b.store.getNote(n.id)?.deletedAt).not.toBeNull();
    const notices = await fetchNotices(b.api);
    const notice = notices.find((x) => x.kind === "edit_to_deleted_note" && x.note_id === n.id);
    expect(notice).toBeDefined();
    const copyId = (notice!.payload as { recovered_note_id: string }).recovered_note_id;
    expect(b.store.getNote(copyId)?.deletedAt).toBeNull();
    expect(b.text(copyId)).toContain("typed on B while offline");
    await a.sync();
    expect(a.store.getNote(n.id)?.deletedAt).not.toBeNull();
    expect(a.text(copyId)).toContain("typed on B while offline");
  });

  it("restore within 30 days from another device (R7.AC1)", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("restore me") });
    await a.sync();
    a.store.deleteNote(n.id);
    await a.sync();
    await b.sync();
    expect(b.store.listTrash().some((x) => x.id === n.id)).toBe(true);
    b.store.restoreNote(n.id);
    await b.sync();
    await a.sync();
    expect(a.store.getNote(n.id)?.deletedAt).toBeNull();
    expect(a.store.listNotes({ kind: "all" }).some((x) => x.id === n.id)).toBe(true);
  });

  it("delete now on A purges on B (R7.AC4)", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("purge me") });
    type(a, n.id, "gone for good");
    await a.sync();
    await b.sync();
    expect(b.store.getNote(n.id)).toBeDefined();
    a.store.purgeNote(n.id);
    await a.sync();
    await b.sync();
    expect(b.store.getNote(n.id)).toBeUndefined();
    expect(b.store.search("gone for good")).toEqual([]);
  });

  it("the server's minimum version above the app: sync pauses, local edits are still saved (R3.AC5)", async () => {
    const old = await device("old");
    await old.sync();
    old.setClientVersion("0.1.0"); // the server's MIN_APP_VERSION is 0.5.0
    const n = old.store.createNote({ title: unique("kept locally") });
    await old.sync();
    expect(old.loop.status.kind).toBe("update_needed");
    expect(old.store.getNote(n.id)).toBeDefined();
    expect(old.store.unsentCount()).toBeGreaterThan(0);
    const fresh = await makeDevice("too old to sign in", { signIn: false, clientVersion: "0.1.0" });
    await expect(fresh.session.signIn(env.email, env.password)).rejects.toBeInstanceOf(
      UpgradeRequiredError,
    );
  });
});

describe("guest history before sign-in", () => {
  it("a folder made, binned with its note and restored as a guest arrives whole after the upload", async () => {
    const a = await device("A", { signIn: false });
    const f = a.store.createFolder(unique("Work"), null);
    const n = a.store.createNote({ folderId: f.id, title: unique("in Work") });
    a.store.deleteFolder(f.id);
    a.store.restoreFolder(f.id);
    await a.session.signIn(env.email, env.password);
    a.store.adoptGuest(a.store.space);
    await a.sync();
    expect(a.store.syncWarnings()).toEqual([]);
    const b = await device("B");
    await b.sync();
    expect(b.store.getFolder(f.id)?.name).toBe(f.name);
    expect(b.store.getNote(n.id)?.folderId).toBe(f.id);
  });
});
