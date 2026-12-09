/**
 * Two people, live (P3b-P5) against the real server: an account made from a team invitation, a
 * shared note, both editors on the app's own live client (Node's WebSocket), presence, the 2 s gate
 * (R4.AC1), concurrent typing that loses nothing (R4.AC2), and a revoke mid-edit (R5.AC3).
 */
import * as Y from "yjs";
import { WebSocket as NodeWebSocket } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { DOC_FRAGMENT_NAME } from "@note/shared";
import { plainText } from "../../note-text";
import { LiveClient, liveUrl, type PresentUser, type SocketLike } from "../live";
import { SharesClient } from "../shares";
import { TeamsClient } from "../teams";
import { makeDevice, stopAll, until, type Device } from "./harness";

const open: Device[] = [];
const sockets: LiveClient[] = [];
afterEach(() => {
  stopAll(...open);
  for (const s of sockets) s.close();
  open.length = 0;
  sockets.length = 0;
});

const tag = () => Math.random().toString(36).slice(2, 8);

/** An editor: a Yjs doc kept in step through the live client, as the note screen does. */
function editor(device: Device, noteId: string) {
  const doc = new Y.Doc();
  for (const u of device.store.loadBody(noteId)) Y.applyUpdate(doc, u);
  const state = { present: [] as PresentUser[], seq: 0 };
  const live = new LiveClient({
    url: liveUrl(device.api.baseUrl),
    createSocket: (url) => new NodeWebSocket(url) as unknown as SocketLike,
    accessToken: () => device.session.accessToken(),
    clientVersion: "1.0.0",
    onUpdate: (_note, update) => Y.applyUpdate(doc, update, "remote"),
    onAck: () => {},
    onRejected: () => {},
    onSessionEnded: () => {},
    onUpgradeRequired: () => {},
    onPresence: (_note, users) => {
      state.present = users;
    },
    stateVectorOf: () => Y.encodeStateVector(doc),
  });
  sockets.push(live);
  live.follow(noteId, Y.encodeStateVector(doc));
  const type = (words: string) => {
    const before = Y.encodeStateVector(doc);
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText(words)]);
    const frag = doc.getXmlFragment(DOC_FRAGMENT_NAME);
    frag.insert(frag.length, [p]);
    live.send(noteId, Y.encodeStateAsUpdate(doc, before), `r${++state.seq}`);
  };
  return { doc, live, state, type, text: () => plainText(doc) };
}

async function twoPeople() {
  const alice = await makeDevice("alice");
  open.push(alice);
  const teams = new TeamsClient(alice.api);
  const team = await teams.create(`E2E ${tag()}`);
  const inv = await teams.invite(team.id);
  const bob = await makeDevice("bob", { signIn: false });
  open.push(bob);
  await bob.session.acceptInvitation(
    inv.code,
    `bob-${tag()}@example.test`,
    "a long enough password",
  );
  const note = alice.store.createNote({ title: `shared ${tag()}` });
  await alice.sync();
  await new SharesClient(alice.api).add(note.id, bob.session.userId!, team.id);
  await bob.sync();
  expect(bob.store.getNote(note.id)?.shared).toBe(true);
  return { alice, bob, noteId: note.id };
}

describe("two people co-editing live against the real server", () => {
  it("presence, the 2 s gate and concurrent typing without loss (R4.AC1-AC3)", async () => {
    const { alice, bob, noteId } = await twoPeople();
    const a = editor(alice, noteId);
    const b = editor(bob, noteId);
    await until(
      () => a.state.present.length === 2 && b.state.present.length === 2,
      5_000,
      "presence",
    );
    expect(a.state.present.map((u) => u.userId)).toContain(bob.session.userId);

    // R4.AC1: each edit reaches the other person within 2 s.
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const words = `alice line ${i} ${tag()}`;
      a.type(words);
      times.push(await until(() => b.text().includes(words), 2_000, `edit ${i} on bob's side`));
      await new Promise((r) => setTimeout(r, 30));
    }
    times.sort((x, y) => x - y);
    console.log(
      `R4.AC1: live edit latency over ${times.length} edits: median ${times[times.length >> 1]} ms, max ${times.at(-1)} ms`,
    );
    expect(times.at(-1)!).toBeLessThan(2_000);

    // R4.AC2: both type at the same moment; both end with both texts.
    const mine = `alice says ${tag()}`;
    const yours = `bob says ${tag()}`;
    a.type(mine);
    b.type(yours);
    await until(
      () => [a, b].every((e) => e.text().includes(mine) && e.text().includes(yours)),
      5_000,
      "both edits on both sides",
    );
    expect(a.text()).toBe(b.text());

    // Bob closes the note: alice sees she is alone.
    b.live.unfollow(noteId);
    await until(() => a.state.present.length === 1, 5_000, "bob leaving presence");
  });

  it("a revoke mid-edit stops the recipient at once; the owner keeps editing (R5.AC3)", async () => {
    const { alice, bob, noteId } = await twoPeople();
    const a = editor(alice, noteId);
    const b = editor(bob, noteId);
    await until(() => b.state.present.length === 2, 5_000, "presence");
    await new SharesClient(alice.api).remove(noteId, bob.session.userId!);
    await until(() => b.state.present.length === 0, 2_000, "bob's follow denied");
    const after = `after the revoke ${tag()}`;
    a.type(after);
    await new Promise((r) => setTimeout(r, 500));
    expect(b.text()).not.toContain(after);
    // Bob's next sync removes his copy.
    await bob.sync();
    expect(bob.store.getNote(noteId)).toBeUndefined();
  });
});
