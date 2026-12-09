/**
 * Attachments end to end (P6) against the real server: the app's AttachmentSync with a Node
 * transfer (files on disk, real fetch) in place of expo-file-system. One person adds an image to a
 * note while offline; it uploads on the next pass; the person it is shared with downloads the same
 * bytes; after a revoke the download is refused.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AttachmentSync, TransferFailedError, type Transfer } from "../attachments";
import { SharesClient } from "../shares";
import { TeamsClient } from "../teams";
import { makeDevice, stopAll, type Device } from "./harness";

const dirs: string[] = [];
const open: Device[] = [];
afterEach(() => {
  stopAll(...open);
  open.length = 0;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// The smallest valid PNG (1x1).
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function nodeTransfer(o: { offline: () => boolean }): Transfer {
  return {
    upload: async (url, fileUri, headers) => {
      if (o.offline()) throw new TypeError("offline");
      const r = await fetch(url, {
        method: "PUT",
        headers,
        body: readFileSync(fileURLToPath(fileUri)),
      });
      return { status: r.status, body: await r.text() };
    },
    download: async (url, toUri, headers) => {
      if (o.offline()) throw new TypeError("offline");
      const r = await fetch(url, { headers });
      if (r.status === 200) writeFileSync(fileURLToPath(toUri), Buffer.from(await r.arrayBuffer()));
      return { status: r.status };
    },
  };
}

function attachmentsOf(device: Device) {
  const dir = mkdtempSync(join(tmpdir(), "att-"));
  dirs.push(dir);
  return {
    dir,
    sync: new AttachmentSync({
      store: device.store,
      api: device.api,
      accessToken: () => device.session.accessToken(),
      refresh: () => device.session.refresh(),
      transfer: nodeTransfer({ offline: () => !device.online }),
      cacheDir: pathToFileURL(dir).href + "/",
    }),
  };
}

const tag = () => Math.random().toString(36).slice(2, 8);

describe("attachments against the real server", () => {
  it("an image added offline uploads later; the recipient downloads it; a revoke stops that (R1.AC4)", async () => {
    const alice = await makeDevice("alice");
    open.push(alice);
    const teams = new TeamsClient(alice.api);
    const team = await teams.create(`Media ${tag()}`);
    const bob = await makeDevice("bob", { signIn: false });
    open.push(bob);
    await bob.session.acceptInvitation(
      (await teams.invite(team.id)).code,
      `bob-${tag()}@example.test`,
      "a long enough password",
    );

    // Offline: the note and the image stay on alice's device.
    const a = attachmentsOf(alice);
    alice.online = false;
    const note = alice.store.createNote({ title: `photo ${tag()}` });
    const file = join(a.dir, "picked.png");
    writeFileSync(file, PNG);
    const id = globalThis.crypto.randomUUID();
    alice.store.addAttachment({
      id,
      noteId: note.id,
      kind: "image",
      name: "picked.png",
      size: PNG.length,
      localUri: pathToFileURL(file).href,
    });
    expect(await a.sync.uploadPending()).toBe(0);

    // Back online: the note goes first, then the image.
    alice.online = true;
    await alice.sync();
    expect(await a.sync.uploadPending()).toBe(1);
    expect(alice.store.getAttachment(note.id, id)?.state).toBe("uploaded");

    // Shared with bob: his device downloads the same bytes.
    await new SharesClient(alice.api).add(note.id, bob.session.userId!, team.id);
    await bob.sync();
    const b = attachmentsOf(bob);
    const got = await b.sync.localFile(note.id, id);
    expect(readFileSync(fileURLToPath(got.localUri!)).equals(PNG)).toBe(true);

    // After the revoke a new download is refused.
    await new SharesClient(alice.api).remove(note.id, bob.session.userId!);
    const fresh = attachmentsOf(bob);
    bob.store.removeShared(note.id, false);
    await expect(fresh.sync.localFile(note.id, id)).rejects.toBeInstanceOf(TransferFailedError);
  });
});
