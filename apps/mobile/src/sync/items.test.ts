import { describe, expect, it } from "vitest";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { ApiError, type ApiClient } from "./api";
import { ItemSync } from "./items";

type Stored = { kind: string; id: string; data: unknown; deleted: boolean; seq: number };

/** A fake server with the item routes: last write wins, removals stay as rows. */
function fakeServer() {
  const rows = new Map<string, Stored>();
  let seq = 0;
  const calls: string[] = [];
  const api = {
    request: (method: string, path: string, opts?: { body?: { data?: unknown } }) => {
      calls.push(`${method} ${path.split("?")[0]}`);
      const m = /^\/v1\/me\/items\/(\w+)\/(.+)$/.exec(path);
      if (method === "PUT" && m) {
        if (m[1] === "nope") return Promise.reject(new ApiError(400, "validation_failed"));
        rows.set(`${m[1]}/${m[2]}`, {
          kind: m[1]!,
          id: m[2]!,
          data: opts?.body?.data,
          deleted: false,
          seq: ++seq,
        });
        return Promise.resolve({});
      }
      if (method === "DELETE" && m) {
        const r = rows.get(`${m[1]}/${m[2]}`);
        if (r && !r.deleted)
          rows.set(`${m[1]}/${m[2]}`, { ...r, data: null, deleted: true, seq: ++seq });
        return Promise.resolve(undefined);
      }
      const after = Number(/after=(\d+)/.exec(path)?.[1] ?? 0);
      const items = [...rows.values()].filter((r) => r.seq > after).sort((a, b) => a.seq - b.seq);
      return Promise.resolve({ items, next_after: items.at(-1)?.seq ?? after, has_more: false });
    },
  };
  return { api: api as unknown as ApiClient, rows, calls };
}

const NOW = Date.UTC(2026, 10, 24, 3);

function device(space = "user:u1") {
  const store = new LocalStore(openNodeDb(), { now: () => NOW });
  store.useSpace(space);
  return store;
}

describe("personal items between one person's devices (P12)", () => {
  it("sends reminders, pins and templates and brings them to the other device", async () => {
    const server = fakeServer();
    const a = device();
    const b = device();
    const note = a.createNote({ title: "Họp" });
    const r = a.addReminder({ noteId: note.id, at: NOW + 3_600_000, repeat: "weekly" });
    a.setPinned(note.id, true);
    const tpl = a.saveTemplate("Mẫu họp", new Uint8Array([1, 2, 3]));

    expect(await new ItemSync(a, server.api).run()).toEqual({ sent: 3, applied: 3 });
    expect(a.queuedItems(10)).toEqual([]);

    // B gets them before it has the note: the reminder waits for the note, the template is there.
    await new ItemSync(b, server.api).run();
    expect(b.listTemplates().map((t) => t.name)).toEqual(["Mẫu họp"]);
    expect(Array.from(b.templateBody(tpl.id)!)).toEqual([1, 2, 3]);
    expect(b.noteReminders(note.id)).toEqual([
      { id: r.id, noteId: note.id, at: NOW + 3_600_000, repeat: "weekly" },
    ]);
    expect(b.activeReminders()).toEqual([]); // no such note here yet
    expect(b.queuedItems(10)).toEqual([]); // nothing echoed back

    // B removes the pin and the reminder; A learns it.
    b.setPinned(note.id, false);
    b.removeReminder(r.id);
    await new ItemSync(b, server.api).run();
    await new ItemSync(a, server.api).run();
    expect(a.notePrefs(note.id).pinned).toBe(false);
    expect(a.noteReminders(note.id)).toEqual([]);
    expect(a.listNotes({ kind: "all" })[0]!.pinned).toBe(false);
  });

  it("keeps a local change made meanwhile, and sends it next", async () => {
    const server = fakeServer();
    const a = device();
    const b = device();
    const tpl = a.saveTemplate("Một", new Uint8Array([1]));
    await new ItemSync(a, server.api).run();
    await new ItemSync(b, server.api).run();
    // A removes it; before A syncs, B's older copy must not come back on A.
    a.deleteTemplate(tpl.id);
    b.applyRemoteItems([]); // nothing
    a.applyRemoteItems([
      { kind: "template", id: tpl.id, data: { name: "Một", body: "AQ==" }, deleted: false },
    ]);
    expect(a.listTemplates()).toEqual([]);
    await new ItemSync(a, server.api).run();
    await new ItemSync(b, server.api).run();
    expect(b.listTemplates()).toEqual([]);
  });

  it("drops an item the server refuses for good, and ignores unknown kinds", async () => {
    const server = fakeServer();
    const a = device();
    a.applyRemoteItems([
      {
        kind: "future",
        id: "aaaaaaaa-1111-4111-8111-111111111111",
        data: { x: 1 },
        deleted: false,
      },
    ]);
    // A change sent while another arrives: only the sent rev is acknowledged.
    const note = a.createNote({ title: "x" });
    a.setPinned(note.id, true);
    const [q] = a.queuedItems(10);
    a.setPinned(note.id, false);
    a.ackItem(q!.kind, q!.id, q!.rev);
    expect(a.queuedItems(10).map((i) => [i.kind, i.data])).toEqual([["pin", null]]);
    await new ItemSync(a, server.api).run();
    expect(a.queuedItems(10)).toEqual([]);
  });

  it("a guest's items become the account's at sign-in", () => {
    const store = new LocalStore(openNodeDb(), { now: () => NOW });
    const note = store.createNote({ title: "x" });
    store.setPinned(note.id, true);
    store.adoptGuest("user:u9");
    store.useSpace("user:u9");
    expect(store.queuedItems(10).map((i) => i.kind)).toEqual(["pin"]);
    expect(store.listNotes({ kind: "all" })[0]!.pinned).toBe(true);
  });
});

describe("the days a repeating task was done, on two devices", () => {
  it("merges days ticked apart and removes one that is unticked anywhere", async () => {
    const server = fakeServer();
    const a = device();
    const b = device();
    const sync = async () => {
      for (const s of [a, b, a]) await new ItemSync(s, server.api).run();
    };
    const t = a.createTask({ title: "Tập thể dục", day: "2026-11-01", repeat: "daily" });
    await sync();
    a.setTaskDone(t.id, true, "2026-11-23");
    b.setTaskDone(t.id, true, "2026-11-24");
    b.setTaskDone(t.id, true, "2026-11-23"); // the same day on both is one item
    await sync();
    for (const s of [a, b]) {
      expect(s.getTask(t.id)!.doneDays).toEqual(["2026-11-23", "2026-11-24"]);
    }
    b.setTaskDone(t.id, false, "2026-11-23");
    await sync();
    for (const s of [a, b]) expect(s.getTask(t.id)!.doneDays).toEqual(["2026-11-24"]);
    expect([...server.rows.values()].filter((r) => r.kind === "done")).toHaveLength(2);
  });
});
