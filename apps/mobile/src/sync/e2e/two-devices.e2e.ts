import { afterEach, describe, expect, it } from "vitest";
import { env, makeDevice, stopAll, type, until, type Device } from "./harness";

const open: Device[] = [];
async function device(name: string) {
  const d = await makeDevice(name);
  open.push(d);
  return d;
}
afterEach(() => {
  stopAll(...open);
  open.length = 0;
});

const unique = (label: string) => `${label} ${Math.random().toString(36).slice(2, 8)}`;

describe("two devices against the real server", () => {
  it("create on A appears on B in under 5 s (R2.AC1)", async () => {
    const a = await device("A");
    const b = await device("B");
    await a.sync();
    await b.sync();
    a.loop.start();
    b.loop.start();
    await new Promise((r) => setTimeout(r, 200)); // both first passes done
    const title = unique("hello from A");
    const started = Date.now();
    const n = a.store.createNote({ title });
    await until(() => b.store.getNote(n.id)?.title === title, 5_000, "the note on B");
    const ms = Date.now() - started;
    console.log(`R2.AC1: a note created on A was on B after ${ms} ms`);
    expect(ms).toBeLessThan(5_000);
  });

  it("delete on A disappears on B (R2.AC3)", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("to delete") });
    await a.sync();
    await b.sync();
    expect(b.store.listNotes({ kind: "all" }).some((x) => x.id === n.id)).toBe(true);
    a.store.deleteNote(n.id);
    await a.sync();
    await b.sync();
    expect(b.store.listNotes({ kind: "all" }).some((x) => x.id === n.id)).toBe(false);
    expect(b.store.listTrash().some((x) => x.id === n.id)).toBe(true);
  });

  it("offline edits on A arrive after reconnect (R3.AC2)", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("offline") });
    await a.sync();
    a.online = false;
    a.store.updateNote(n.id, { title: "edited offline" });
    type(a, n.id, "typed without a network");
    await a.sync();
    expect(a.loop.status.kind).toBe("offline");
    expect(a.store.unsentCount()).toBeGreaterThan(0);
    a.online = true;
    await a.sync();
    expect(a.store.unsentCount()).toBe(0);
    await b.sync();
    expect(b.store.getNote(n.id)?.title).toBe("edited offline");
    expect(b.text(n.id)).toContain("typed without a network");
  });

  it("both offline edit one note: both texts are on both devices (R3.AC3)", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("shared") });
    type(a, n.id, "first line");
    await a.sync();
    await b.sync();
    a.online = false;
    b.online = false;
    type(a, n.id, "written on A");
    type(b, n.id, "written on B");
    a.online = true;
    b.online = true;
    await a.sync();
    await b.sync();
    await a.sync();
    for (const d of [a, b]) {
      expect(d.text(n.id), d.name).toContain("written on A");
      expect(d.text(n.id), d.name).toContain("written on B");
      expect(d.text(n.id), d.name).toContain("first line");
    }
  });

  it("rename race: both end with the server's last write", async () => {
    const a = await device("A");
    const b = await device("B");
    const n = a.store.createNote({ title: unique("race") });
    await a.sync();
    await b.sync();
    a.store.updateNote(n.id, { title: "A's name" });
    b.store.updateNote(n.id, { title: "B's name" });
    await a.sync(); // A's write first
    await b.sync(); // B's write last: it wins
    await a.sync();
    expect(a.store.getNote(n.id)?.title).toBe("B's name");
    expect(b.store.getNote(n.id)?.title).toBe("B's name");
  });

  it("folder cross-move race: both trees equal, no cycle", async () => {
    const a = await device("A");
    const b = await device("B");
    const x = a.store.createFolder(unique("X"), null);
    const y = a.store.createFolder(unique("Y"), null);
    await a.sync();
    await b.sync();
    a.store.moveFolder(x.id, y.id); // X under Y
    b.store.moveFolder(y.id, x.id); // Y under X
    await a.sync();
    await b.sync(); // refused: folder_cycle, re-read
    await b.sync();
    await a.sync();
    const parents = (d: Device) => [
      d.store.getFolder(x.id)?.parentId,
      d.store.getFolder(y.id)?.parentId,
    ];
    expect(parents(a)).toEqual([y.id, null]);
    expect(parents(b)).toEqual(parents(a));
    expect(b.store.syncWarnings().some((w) => w.code === "folder_cycle")).toBe(true);
  });

  it("logout-all on A ends B at once", async () => {
    const a = await device("A");
    const b = await device("B");
    await b.sync();
    await a.session.signOutEverywhere();
    expect(a.session.state).toBe("signed_out");
    await b.sync();
    expect(b.session.state).toBe("ended");
    expect(b.loop.status.kind).toBe("session_ended");
  });

  it("change password on A ends B; A keeps syncing", async () => {
    const a = await device("A");
    const b = await device("B");
    await b.sync();
    const next = `${env.password}-new`;
    await a.session.changePassword(env.password, next);
    try {
      await b.sync();
      expect(b.session.state).toBe("ended");
      const n = a.store.createNote({ title: unique("after the change") });
      await a.sync();
      expect(a.store.unsentCount()).toBe(0);
      const c = await makeDevice("C", { password: next });
      open.push(c);
      await c.sync();
      expect(c.store.getNote(n.id)).toBeDefined();
    } finally {
      await a.session.changePassword(next, env.password); // later tests sign in with the original
    }
  });
});
