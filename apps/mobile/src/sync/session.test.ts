import { describe, expect, it } from "vitest";
import { LocalStore } from "../store";
import { openNodeDb } from "../store/node-db";
import { ApiClient, NetworkError, SessionEndedError } from "./api";
import { FAKE_ACCESS_MS, FakeAuth, FakeServer, errorReply } from "./fake-server";
import { MemoryStorage } from "./secure-storage";
import { InvalidEmailError, SessionManager } from "./session";

const EMAIL = "alice@example.test";
const PASSWORD = "correct horse battery";
const USER = "11111111-1111-4111-8111-111111111111";

function setup(o: { deviceOffsetMs?: number; sendDate?: boolean; storage?: MemoryStorage } = {}) {
  const server = new FakeServer();
  let serverClock = Date.UTC(2026, 10, 15, 3, 0, 0);
  server.now = () => serverClock;
  server.sendDate = o.sendDate ?? true;
  const auth = new FakeAuth(server);
  auth.addUser(EMAIL, PASSWORD, USER);
  server.on("GET", "/v1/notes", (req) =>
    auth.authorize(req) ? { status: 200, body: { items: [] } } : errorReply(401, "unauthenticated"),
  );
  const storage = o.storage ?? new MemoryStorage();
  const deviceNow = () => serverClock + (o.deviceOffsetMs ?? 0);
  const store = new LocalStore(openNodeDb(), { now: deviceNow });
  const ref: { session?: SessionManager } = {};
  const api = new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: server.fetch,
    clientVersion: "1.0.0",
    platform: "android",
    accessToken: () => ref.session!.accessToken(),
    onUnauthorized: () => ref.session!.refresh(),
    allowHttp: false,
    now: deviceNow,
  });
  const session = new SessionManager({ api, storage, store });
  ref.session = session;
  return {
    server,
    auth,
    storage,
    store,
    api,
    session,
    advance: (ms: number) => (serverClock += ms),
    count: (path: string) => server.requests.filter((r) => r.path === path).length,
  };
}

describe("SessionManager", () => {
  it("sign-in stores the refresh token and switches the store to user:<id>", async () => {
    const t = setup();
    let told = 0;
    t.session.subscribe(() => told++);
    expect(t.session.state).toBe("signed_out");
    await t.session.signIn(EMAIL, PASSWORD);
    expect(t.session.state).toBe("signed_in");
    expect(t.session.userId).toBe(USER);
    expect(t.session.email).toBe(EMAIL);
    expect(await t.storage.get("session.refresh")).toMatch(/^nr_/);
    expect(await t.storage.get("session.user")).toBe(USER);
    expect(await t.storage.get("session.email")).toBe(EMAIL);
    expect(t.store.space).toBe(`user:${USER}`);
    expect(told).toBeGreaterThan(0);
    await expect(t.api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
  });

  it("refuses an email of the wrong shape before any request", async () => {
    const t = setup();
    for (const bad of ["alice", "alice@", "@example.test", "a b@example.test", ""]) {
      await expect(t.session.signIn(bad, PASSWORD)).rejects.toBeInstanceOf(InvalidEmailError);
    }
    expect(t.server.requests).toHaveLength(0);
  });

  it("a wrong password is an ApiError 401 and leaves the session signed out", async () => {
    const t = setup();
    await expect(t.session.signIn(EMAIL, "wrong password!")).rejects.toMatchObject({ status: 401 });
    expect(t.session.state).toBe("signed_out");
    expect(t.store.space).toBe("guest");
  });

  it("refreshes when under 60 s are left, measured on the server clock", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    const first = await t.session.accessToken();
    t.advance(FAKE_ACCESS_MS - 61_000);
    expect(await t.session.accessToken()).toBe(first);
    expect(t.count("/v1/auth/refresh")).toBe(0);
    t.advance(2_000);
    const second = await t.session.accessToken();
    expect(second).not.toBe(first);
    expect(t.count("/v1/auth/refresh")).toBe(1);
    expect(await t.storage.get("session.refresh")).toMatch(/^nr_/);
  });

  it("two parallel accessToken() calls cause one refresh", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    t.advance(FAKE_ACCESS_MS);
    const [a, b] = await Promise.all([t.session.accessToken(), t.session.accessToken()]);
    expect(a).toBe(b);
    expect(a).not.toBeNull();
    expect(t.count("/v1/auth/refresh")).toBe(1);
  });

  for (const offset of [3 * 3600_000, -3 * 3600_000]) {
    it(`TestClockHoursOff: device clock ${offset > 0 ? "3 h ahead" : "3 h behind"}`, async () => {
      const t = setup({ deviceOffsetMs: offset });
      await t.session.signIn(EMAIL, PASSWORD);
      for (let i = 0; i < 8; i++) {
        await expect(t.api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
        t.advance(4 * 60_000);
      }
      // About one refresh per 15 minutes of server time, never one per request.
      expect(t.count("/v1/auth/refresh")).toBeLessThanOrEqual(3);
      // A 401 for a token the device still trusts: one refresh, one repeat, success.
      t.auth.refuseOnce.add((await t.session.accessToken())!);
      const before = t.count("/v1/auth/refresh");
      await expect(t.api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
      expect(t.count("/v1/auth/refresh")).toBe(before + 1);
    });
  }

  it("TestClockHoursOff without a Date header: no refresh loop", async () => {
    const t = setup({ deviceOffsetMs: 3 * 3600_000, sendDate: false });
    await t.session.signIn(EMAIL, PASSWORD);
    for (let i = 0; i < 6; i++) {
      await expect(t.api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
    }
    expect(t.count("/v1/auth/refresh")).toBeLessThanOrEqual(1);
    const behind = setup({ deviceOffsetMs: -3 * 3600_000, sendDate: false });
    await behind.session.signIn(EMAIL, PASSWORD);
    behind.advance(FAKE_ACCESS_MS + 60_000); // the device still trusts the token: the 401 path
    await expect(behind.api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
    expect(behind.count("/v1/auth/refresh")).toBe(1);
  });

  it("a failed refresh ends the session and keeps local data", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    const note = t.store.createNote({ title: "keep me" });
    t.auth.endAll(USER);
    t.advance(FAKE_ACCESS_MS);
    await expect(t.api.request("GET", "/v1/notes")).rejects.toBeInstanceOf(SessionEndedError);
    expect(t.session.state).toBe("ended");
    expect(t.session.email).toBe(EMAIL);
    expect(t.store.space).toBe(`user:${USER}`);
    expect(t.store.getNote(note.id)?.title).toBe("keep me");
    expect(await t.storage.get("session.refresh")).toBeNull();
    expect(await t.session.accessToken()).toBeNull();
  });

  it("a refresh that cannot reach the server does not end the session", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    t.advance(FAKE_ACCESS_MS);
    t.server.dropNext = true;
    await expect(t.session.accessToken()).rejects.toBeInstanceOf(NetworkError);
    expect(t.session.state).toBe("signed_in");
    expect(await t.session.accessToken()).not.toBeNull();
  });

  it("signOut calls logout, wipes the space and removes the keys", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    const note = t.store.createNote({ title: "account note" });
    await t.session.signOut();
    expect(t.count("/v1/auth/logout")).toBe(1);
    expect(t.session.state).toBe("signed_out");
    expect(t.store.space).toBe("guest");
    expect(t.store.spaceCounts(`user:${USER}`)).toEqual({ notes: 0, folders: 0 });
    expect(t.store.getNote(note.id)).toBeUndefined();
    for (const k of ["session.refresh", "session.user", "session.email"]) {
      expect(await t.storage.get(k), k).toBeNull();
    }
  });

  it("signOut still wipes when the server is unreachable", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    t.store.createNote({ title: "account note" });
    t.server.dropNext = true;
    await t.session.signOut();
    expect(t.session.state).toBe("signed_out");
    expect(t.store.spaceCounts(`user:${USER}`)).toEqual({ notes: 0, folders: 0 });
    expect(await t.storage.get("session.refresh")).toBeNull();
  });

  it("eraseAccount deletes on the server and wipes this device; a wrong password deletes nothing", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    await expect(t.session.eraseAccount(EMAIL, "not the password")).rejects.toMatchObject({
      status: 403,
    });
    expect(t.session.state).toBe("signed_in");
    await t.session.eraseAccount(EMAIL, PASSWORD);
    expect(t.session.state).toBe("signed_out");
    expect(await t.storage.get("session.refresh")).toBeNull();
  });

  it("changePassword stores the returned pair; a wrong current password keeps the session", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    const before = await t.storage.get("session.refresh");
    await expect(
      t.session.changePassword("not the password", "a new long password"),
    ).rejects.toMatchObject({
      status: 403,
      code: "current_password_wrong",
    });
    expect(t.session.state).toBe("signed_in");
    await t.session.changePassword(PASSWORD, "a new long password");
    const after = await t.storage.get("session.refresh");
    expect(after).toMatch(/^nr_/);
    expect(after).not.toBe(before);
    await expect(t.api.request("GET", "/v1/notes")).resolves.toEqual({ items: [] });
  });

  it("signOutEverywhere ends every session, then this device too", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    await t.session.signOutEverywhere();
    expect(t.count("/v1/auth/logout-all")).toBe(1);
    expect(t.session.state).toBe("signed_out");
    expect(t.store.space).toBe("guest");
    expect(await t.storage.get("session.refresh")).toBeNull();
  });

  it("signOutEverywhere that cannot reach the server changes nothing", async () => {
    const t = setup();
    await t.session.signIn(EMAIL, PASSWORD);
    t.server.dropNext = true;
    await expect(t.session.signOutEverywhere()).rejects.toBeInstanceOf(NetworkError);
    expect(t.session.state).toBe("signed_in");
  });

  it("restore picks up a stored session, or an ended one", async () => {
    const storage = new MemoryStorage();
    const t = setup({ storage });
    await t.session.signIn(EMAIL, PASSWORD);
    const again = setup({ storage });
    await again.session.restore();
    expect(again.session.state).toBe("signed_in");
    expect(again.store.space).toBe(`user:${USER}`);
    await storage.remove("session.refresh");
    const ended = setup({ storage });
    await ended.session.restore();
    expect(ended.session.state).toBe("ended");
    expect(ended.session.email).toBe(EMAIL);
    expect(ended.store.space).toBe(`user:${USER}`);
    const fresh = setup();
    await fresh.session.restore();
    expect(fresh.session.state).toBe("signed_out");
    expect(fresh.store.space).toBe("guest");
  });
});
