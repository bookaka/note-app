import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "@note/shared";
import { LiveClient, liveUrl, type SocketLike } from "./live";

const NOTE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code?: number }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  frame(f: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(f) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const got = {
    updates: [] as [string, number[]][],
    acks: [] as string[],
    rejected: [] as unknown[],
    ended: 0,
    upgrade: 0,
  };
  const live = new LiveClient({
    url: "wss://api.example.test/v1/live",
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    accessToken: () => Promise.resolve("access-1"),
    clientVersion: "1.0.0",
    onUpdate: (note, update) => got.updates.push([note, [...update]]),
    onAck: (ref) => got.acks.push(ref),
    onRejected: (r) => got.rejected.push(r),
    onSessionEnded: () => got.ended++,
    onUpgradeRequired: () => got.upgrade++,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => {},
    random: () => 1,
  });
  return { live, sockets, timers, got, last: () => sockets.at(-1)! };
}

describe("LiveClient", () => {
  it("sends auth first, then open with the state vector", async () => {
    const t = setup();
    t.live.follow(NOTE, new Uint8Array([1, 2]));
    t.last().open();
    await settle();
    expect(t.last().sent[0]).toEqual({ t: "auth", token: "access-1", client_version: "1.0.0" });
    expect(t.last().sent[1]).toEqual({
      t: "open",
      note: NOTE,
      sv: bytesToBase64(new Uint8Array([1, 2])),
    });
  });

  it("applies sync frames (several in a row too) and relayed updates", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    t.last().frame({ t: "sync", note: NOTE, data: bytesToBase64(new Uint8Array([1])), head: 0 });
    t.last().frame({ t: "sync", note: NOTE, data: bytesToBase64(new Uint8Array([2])), head: 7 });
    t.last().frame({ t: "update", note: NOTE, data: bytesToBase64(new Uint8Array([3])) });
    expect(t.got.updates).toEqual([
      [NOTE, [1]],
      [NOTE, [2]],
      [NOTE, [3]],
    ]);
  });

  it("sends updates of a followed note and reports the ack by ref", async () => {
    const t = setup();
    t.live.follow(NOTE);
    expect(t.live.send(NOTE, new Uint8Array([9]), "41")).toBe(false); // not connected yet: queued
    t.last().open();
    await settle();
    const update = t.last().sent.find((f) => f.t === "update")!;
    expect(update).toEqual({
      t: "update",
      note: NOTE,
      data: bytesToBase64(new Uint8Array([9])),
      ref: "41",
    });
    expect(t.live.send(NOTE, new Uint8Array([8]), "42")).toBe(true);
    t.last().frame({ t: "ack", ref: "41", head: 3 });
    expect(t.got.acks).toEqual(["41"]);
  });

  it("reports rejected updates", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    t.live.send(NOTE, new Uint8Array([9]), "7");
    t.last().frame({
      t: "rejected",
      note: NOTE,
      ref: "7",
      reason: "deleted",
      recovered_note_id: "r1",
    });
    expect(t.got.rejected).toEqual([
      { noteId: NOTE, ref: "7", reason: "deleted", recoveredNoteId: "r1" },
    ]);
  });

  it("4006 reconnects after 0.5 s doubling to 30 s; it re-follows and re-sends what was not acked", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    t.live.send(NOTE, new Uint8Array([5]), "1");
    t.live.send(NOTE, new Uint8Array([6]), "2");
    t.last().frame({ t: "ack", ref: "1", head: 1 });
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      t.last().drop(4006);
      delays.push(t.timers.at(-1)!.ms);
      t.timers.at(-1)!.fn();
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    t.last().open();
    await settle();
    const frames = t.last().sent.map((f) => f.t);
    expect(frames).toEqual(["auth", "open", "update"]);
    expect(base64ToBytes(t.last().sent[2]!.data as string)).toEqual(new Uint8Array([6]));
    // A good sync resets the wait.
    t.last().frame({ t: "sync", note: NOTE, data: bytesToBase64(new Uint8Array([0])), head: 2 });
    t.last().drop(1006);
    expect(t.timers.at(-1)!.ms).toBe(500);
  });

  it("4002 ends the session and 4426 asks for an update; neither reconnects", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    t.last().drop(4002);
    expect(t.got.ended).toBe(1);
    expect(t.timers).toHaveLength(0);
    const u = setup();
    u.live.follow(NOTE);
    u.last().open();
    await settle();
    u.last().drop(4426);
    expect(u.got.upgrade).toBe(1);
    expect(u.timers).toHaveLength(0);
  });

  it("unfollow sends close_note and close() stops reconnecting", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    t.live.unfollow(NOTE);
    expect(t.last().sent.at(-1)).toEqual({ t: "close_note", note: NOTE });
    t.live.close();
    t.last().drop(1000);
    expect(t.timers).toHaveLength(0);
  });
});

describe("liveUrl", () => {
  it("turns the server address into the socket address", () => {
    expect(liveUrl("https://notes.example.com")).toBe("wss://notes.example.com/v1/live");
    expect(liveUrl("https://notes.example.com/")).toBe("wss://notes.example.com/v1/live");
    expect(liveUrl("http://10.0.2.2:8080")).toBe("ws://10.0.2.2:8080/v1/live");
  });
});
