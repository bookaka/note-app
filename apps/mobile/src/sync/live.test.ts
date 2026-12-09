import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64 } from "@note/shared";
import {
  LiveClient,
  PING_EVERY_MS,
  PONG_WITHIN_MS,
  liveUrl,
  type PresentUser,
  type SocketLike,
} from "./live";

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
  const sv: { current: Uint8Array | undefined } = { current: undefined };
  const sockets: FakeSocket[] = [];
  // Reconnect waits, and (apart) the heartbeat's ping and dead-connection timers.
  const timers: { fn: () => void; ms: number }[] = [];
  const beats: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const got = {
    updates: [] as [string, number[]][],
    acks: [] as string[],
    rejected: [] as unknown[],
    ended: 0,
    upgrade: 0,
    presence: [] as [string, PresentUser[]][],
    denied: [] as string[],
    opened: [] as string[],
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
    onPresence: (note, users) => got.presence.push([note, users]),
    onOpenDenied: (note) => got.denied.push(note),
    onOpened: (note) => got.opened.push(note),
    stateVectorOf: () => sv.current,
    setTimer: (fn, ms) => {
      if (ms === PING_EVERY_MS || ms === PONG_WITHIN_MS) {
        const b = { fn, ms, cleared: false };
        beats.push(b);
        return b;
      }
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: (h) => {
      if (typeof h === "object" && h !== null) (h as { cleared: boolean }).cleared = true;
    },
    random: () => 1,
  });
  return { live, sockets, timers, beats, got, sv, last: () => sockets.at(-1)! };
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

describe("LiveClient presence, suspend and heartbeat (P5)", () => {
  it("passes presence on for followed notes and clears it when the note or the socket is lost", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    const users = [
      { user_id: "u-a", email: "alice@example.test" },
      { user_id: "u-b", email: "bob@example.test" },
    ];
    t.last().frame({ t: "presence", note: NOTE, users });
    t.last().frame({ t: "presence", note: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", users });
    expect(t.got.presence).toEqual([
      [
        NOTE,
        [
          { userId: "u-a", email: "alice@example.test" },
          { userId: "u-b", email: "bob@example.test" },
        ],
      ],
    ]);
    t.last().drop(1006);
    expect(t.got.presence.at(-1)).toEqual([NOTE, []]);
  });

  it("suspends in the background and reconnects at once on resume with the current state vector", async () => {
    const t = setup();
    t.live.follow(NOTE, new Uint8Array([1]));
    t.last().open();
    await settle();
    t.live.send(NOTE, new Uint8Array([7]), "9");
    t.live.suspend();
    expect(t.last().readyState).toBe(3);
    expect(t.sockets).toHaveLength(1);
    expect(t.timers).toHaveLength(0); // no reconnect while in the background
    t.live.send(NOTE, new Uint8Array([8]), "10"); // typed offline: goes after resume
    t.sv.current = new Uint8Array([4, 4]);
    t.live.resume();
    expect(t.sockets).toHaveLength(2);
    t.last().open();
    await settle();
    expect(t.last().sent.map((f) => f.t)).toEqual(["auth", "open", "update", "update"]);
    expect(t.last().sent[1]).toEqual({
      t: "open",
      note: NOTE,
      sv: bytesToBase64(new Uint8Array([4, 4])),
    });
  });

  it("pings while connected and replaces a connection that stopped answering", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    const ping = t.beats.find((b) => b.ms === PING_EVERY_MS && !b.cleared)!;
    ping.fn();
    expect(t.last().sent.at(-1)).toEqual({ t: "ping" });
    // A pong in time keeps it.
    t.last().frame({ t: "pong" });
    expect(t.beats.find((b) => b.ms === PONG_WITHIN_MS)!.cleared).toBe(true);
    // Next ping gets no answer: the socket is closed and a reconnect is scheduled.
    t.beats
      .filter((b) => b.ms === PING_EVERY_MS && !b.cleared)
      .at(-1)!
      .fn();
    const dead = t.beats.filter((b) => b.ms === PONG_WITHIN_MS && !b.cleared).at(-1)!;
    dead.fn();
    expect(t.sockets[0]!.readyState).toBe(3);
    expect(t.timers.at(-1)!.ms).toBe(500);
    t.timers.at(-1)!.fn();
    expect(t.sockets).toHaveLength(2);
  });
});

describe("liveUrl", () => {
  it("a note the server does not know yet stays followed and is opened again until it does", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    t.last().frame({ t: "denied", note: NOTE });
    expect(t.got.denied).toEqual([NOTE]);
    // while it is denied nothing is sent over the socket (the ordinary sync carries the edits)
    expect(t.live.send(NOTE, new Uint8Array([1]), "r1")).toBe(false);
    // a few seconds later it is opened again; the next denial does not announce itself again
    const before = t.last().sent.length;
    t.timers.at(-1)!.fn();
    expect(t.last().sent.slice(before)).toEqual([{ t: "open", note: NOTE }]);
    t.last().frame({ t: "denied", note: NOTE });
    expect(t.got.denied).toEqual([NOTE]);
    // now the server knows it
    t.timers.at(-1)!.fn();
    t.last().frame({ t: "sync", note: NOTE, data: bytesToBase64(new Uint8Array([9])) });
    expect(t.got.opened).toEqual([NOTE]);
    expect(t.live.send(NOTE, new Uint8Array([1]), "r2")).toBe(true);
  });

  it("gives up on a note that stays denied", async () => {
    const t = setup();
    t.live.follow(NOTE);
    t.last().open();
    await settle();
    for (let i = 0; i < 11; i++) {
      t.last().frame({ t: "denied", note: NOTE });
      t.timers.at(-1)?.fn();
    }
    expect(t.live.send(NOTE, new Uint8Array([1]), "r1")).toBe(false);
    const before = t.last().sent.length;
    t.timers.at(-1)?.fn();
    expect(t.last().sent.length).toBe(before); // no more tries
  });

  it("turns the server address into the socket address", () => {
    expect(liveUrl("https://notes.example.com")).toBe("wss://notes.example.com/v1/live");
    expect(liveUrl("https://notes.example.com/")).toBe("wss://notes.example.com/v1/live");
    expect(liveUrl("http://10.0.2.2:8080")).toBe("ws://10.0.2.2:8080/v1/live");
  });
});
