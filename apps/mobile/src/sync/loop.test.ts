import { describe, expect, it } from "vitest";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { ApiClient } from "./api";
import { FakeData } from "./fake-data";
import { FakeAuth, FakeServer, errorReply } from "./fake-server";
import { SyncLoop } from "./loop";
import { MemoryStorage } from "./secure-storage";
import { SessionManager } from "./session";

const EMAIL = "alice@example.test";
const PASSWORD = "correct horse battery";
const USER = "11111111-1111-4111-8111-111111111111";

/** Timers that run only when the test moves the clock. */
class Clock {
  t = Date.UTC(2026, 10, 15, 3);
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private n = 0;
  setTimer = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimer = (id: unknown) => {
    this.timers = this.timers.filter((x) => x.id !== id);
  };
  /** The delay until the next timer, or null. */
  next(): number | null {
    const at = Math.min(...this.timers.map((x) => x.at));
    return Number.isFinite(at) ? at - this.t : null;
  }
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      await settle();
      const due = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.t = due.at;
      this.timers = this.timers.filter((x) => x !== due);
      due.fn();
    }
    this.t = end;
    await settle();
  }
}

async function settle() {
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
}

async function setup() {
  const clock = new Clock();
  const server = new FakeServer();
  server.now = () => clock.t;
  const auth = new FakeAuth(server);
  auth.addUser(EMAIL, PASSWORD, USER);
  const data = new FakeData(server, auth);
  const store = new LocalStore(openNodeDb(), { now: () => clock.t });
  const ref: { session?: SessionManager } = {};
  const api = new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: (url, init) => server.fetch(url, init), // late-bound: a test may wrap it
    clientVersion: "1.0.0",
    platform: "android",
    accessToken: () => ref.session!.accessToken(),
    onUnauthorized: () => ref.session!.refresh(),
    allowHttp: false,
    now: () => clock.t,
  });
  const session = new SessionManager({ api, storage: new MemoryStorage(), store });
  ref.session = session;
  await session.signIn(EMAIL, PASSWORD);
  const loop = new SyncLoop({
    store,
    api,
    session,
    now: () => clock.t,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    random: () => 1,
  });
  const passes = () => server.requests.filter((r) => r.path === "/v1/changes").length;
  return { clock, server, auth, data, store, session, loop, passes };
}

describe("SyncLoop", () => {
  it("runs a pass at start, then every 3 s", async () => {
    const t = await setup();
    t.loop.start();
    await t.clock.advance(0);
    expect(t.passes()).toBe(1);
    expect(t.loop.status).toEqual({ kind: "synced", waiting: 0 });
    await t.clock.advance(2_900);
    expect(t.passes()).toBe(1);
    await t.clock.advance(100);
    expect(t.passes()).toBe(2);
    await t.clock.advance(6_000);
    expect(t.passes()).toBe(4);
  });

  it("a local change pokes a pass after 1 s and the note reaches the server", async () => {
    const t = await setup();
    t.loop.start();
    await t.clock.advance(0);
    const n = t.store.createNote({ title: "typed" });
    expect(t.loop.status.waiting).toBe(1);
    await t.clock.advance(999);
    expect(t.data.notes.has(n.id)).toBe(false);
    await t.clock.advance(1);
    expect(t.data.notes.get(n.id)?.title).toBe("typed");
    expect(t.loop.status).toEqual({ kind: "synced", waiting: 0 });
  });

  it("backs off 1 s doubling to 60 s after network errors, and resets on success", async () => {
    const t = await setup();
    t.loop.start();
    await t.clock.advance(0);
    const delays: number[] = [];
    t.data.fail("GET", /^\/v1\/changes$/, errorReply(503, "internal"));
    await t.clock.advance(3_000);
    expect(t.loop.status.kind).toBe("offline");
    for (let i = 0; i < 8; i++) {
      t.data.fail("GET", /^\/v1\/changes$/, errorReply(503, "internal"));
      delays.push(t.clock.next()!);
      await t.clock.advance(t.clock.next()!);
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    t.data.failures.length = 0;
    await t.clock.advance(t.clock.next()!);
    expect(t.loop.status.kind).toBe("synced");
    expect(t.clock.next()).toBe(3_000);
  });

  it("an old app stops syncing (update_needed) while local writes still work", async () => {
    const t = await setup();
    t.data.fail("GET", /^\/v1\/changes$/, errorReply(426, "upgrade_required"));
    t.loop.start();
    await t.clock.advance(0);
    expect(t.loop.status.kind).toBe("update_needed");
    const before = t.server.requests.length;
    t.store.createNote({ title: "still works" });
    await t.clock.advance(120_000);
    expect(t.server.requests.length).toBe(before);
    expect(t.store.listNotes({ kind: "all" })).toHaveLength(1);
    expect(t.loop.status).toEqual({ kind: "update_needed", waiting: 1 });
  });

  it("a session ended elsewhere stops the loop with session_ended; local data stays", async () => {
    const t = await setup();
    t.loop.start();
    await t.clock.advance(0);
    t.store.createNote({ title: "mine" });
    t.auth.endAll(USER); // sign-out everywhere from another device
    await t.clock.advance(1_000);
    expect(t.session.state).toBe("ended");
    expect(t.loop.status.kind).toBe("session_ended");
    expect(t.store.listNotes({ kind: "all" })).toHaveLength(1);
    const before = t.server.requests.length;
    await t.clock.advance(60_000);
    expect(t.server.requests.length).toBe(before);
  });

  it("TestSignOutDuringPass: a late answer writes nothing into the wiped space", async () => {
    const t = await setup();
    // Another device made a note; this device's pull will be slow to get its answer.
    const other = await t.server.fetch("https://api.example.test/v1/auth/login", {
      method: "POST",
      headers: {},
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const otherToken = (JSON.parse(await other.text()) as { access_token: string }).access_token;
    await t.server.fetch("https://api.example.test/v1/notes", {
      method: "POST",
      headers: { authorization: `Bearer ${otherToken}` },
      body: JSON.stringify({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "from elsewhere" }),
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const realFetch = t.server.fetch;
    let held = false;
    Object.defineProperty(t.server, "fetch", {
      value: async (url: string, init: Parameters<typeof realFetch>[1]) => {
        const res = await realFetch(url, init);
        if (url.includes("/v1/changes") && !held) {
          held = true;
          await gate; // the answer is on its way while the user signs out
        }
        return res;
      },
    });
    t.loop.start();
    await t.clock.advance(0);
    expect(held).toBe(true);
    await t.session.signOut();
    release();
    await t.clock.advance(5_000);
    expect(t.store.space).toBe("guest");
    expect(t.store.listNotes({ kind: "all" })).toEqual([]);
    expect(t.store.spaceCounts(`user:${USER}`)).toEqual({ notes: 0, folders: 0 });
    expect(t.store.spaceCounts("guest")).toEqual({ notes: 0, folders: 0 });
    expect(t.loop.status.kind).toBe("signed_out");
  });

  it("stop() ends the timers (the app went to the background)", async () => {
    const t = await setup();
    t.loop.start();
    await t.clock.advance(0);
    t.loop.stop();
    await t.clock.advance(60_000);
    expect(t.passes()).toBe(1);
    t.loop.start();
    await t.clock.advance(0);
    expect(t.passes()).toBe(2);
  });
});
