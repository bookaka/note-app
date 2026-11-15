import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { DOC_FRAGMENT_NAME, base64ToBytes, bytesToBase64, type BridgeMessage } from "@note/shared";
import { DocHost, type BodyPersistence, type BridgeLike } from "./doc-host";

/** A fake bridge: the test plays the part of the web view. */
class FakeBridge implements BridgeLike {
  sent: BridgeMessage[] = [];
  private listeners = new Set<(message: BridgeMessage) => void>();
  send(message: BridgeMessage) {
    this.sent.push(message);
  }
  onMessage(listener: (message: BridgeMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /** The web view posts a message to the app. */
  fromWebView(message: BridgeMessage) {
    for (const listener of this.listeners) listener(message);
  }
}

class MemoryPersistence implements BodyPersistence {
  updates: Uint8Array[] = [];
  texts: string[] = [];
  appendCalls = 0;
  failWrites = false;
  load() {
    return [...this.updates];
  }
  append(update: Uint8Array, text: string) {
    this.appendCalls += 1;
    if (this.failWrites) throw new Error("disk full");
    this.updates.push(update);
    this.texts.push(text);
  }
  /** What a fresh document built from the stored updates says. */
  text() {
    const doc = new Y.Doc();
    for (const u of this.updates) Y.applyUpdate(doc, u);
    return doc.getText("t").toString();
  }
}

/** Acts like the editor's own Y.Doc in the web view. */
class FakeWebViewDoc {
  doc = new Y.Doc();
  constructor(private bridge: FakeBridge) {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote")
        this.bridge.fromWebView({ type: "update", update: bytesToBase64(update) });
    });
  }
  type(text: string, at = this.text().length) {
    this.doc.getText("t").insert(at, text);
  }
  text() {
    return this.doc.getText("t").toString();
  }
  /** Handle the messages the app sent to the web view. */
  applyFromApp(messages: BridgeMessage[]) {
    for (const message of messages) {
      if (message.type === "init") Y.applyUpdate(this.doc, base64ToBytes(message.state), "remote");
      if (message.type === "update")
        Y.applyUpdate(this.doc, base64ToBytes(message.update), "remote");
    }
  }
}

const text = (doc: Y.Doc) => doc.getText("t").toString();

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("DocHost persistence (FR3.AC3)", () => {
  it("keeps edits across an app kill: a new host on the same store restores them", async () => {
    const store = new MemoryPersistence();

    // First run: the user types, the app persists.
    const bridge1 = new FakeBridge();
    const host1 = new DocHost({ bridge: bridge1, persistence: store });
    await host1.start();
    const view1 = new FakeWebViewDoc(bridge1);
    bridge1.fromWebView({ type: "ready" });
    view1.type("typed before the kill");
    await vi.advanceTimersByTimeAsync(1000); // debounce passes, state is written
    // ...the app is killed here: no stop(), no flush().

    // Second run: a new host and a new web view, same store.
    const bridge2 = new FakeBridge();
    const host2 = new DocHost({ bridge: bridge2, persistence: store });
    await host2.start();
    const view2 = new FakeWebViewDoc(bridge2);
    bridge2.fromWebView({ type: "ready" });
    view2.applyFromApp(bridge2.sent);
    expect(view2.text()).toBe("typed before the kill");
    expect(text(host2.doc)).toBe("typed before the kill");
  });

  it("answers ready with the current state, also when nothing was stored", async () => {
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: new MemoryPersistence() });
    await host.start();
    bridge.fromWebView({ type: "ready" });
    expect(bridge.sent.length).toBe(1);
    expect(bridge.sent[0]?.type).toBe("init");
  });

  it("answers every ready again (the page announces itself more than once)", async () => {
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: new MemoryPersistence() });
    await host.start();
    bridge.fromWebView({ type: "ready" });
    bridge.fromWebView({ type: "ready" });
    expect(bridge.sent.filter((m) => m.type === "init").length).toBe(2);
  });

  it("appends at most once per debounce window, only what changed since the last save", async () => {
    const store = new MemoryPersistence();
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: store, debounceMs: 300 });
    await host.start();
    const view = new FakeWebViewDoc(bridge);
    view.type("first");
    await vi.advanceTimersByTimeAsync(500);
    expect(store.appendCalls).toBe(1);
    for (let i = 0; i < 20; i += 1) view.type("x");
    await vi.advanceTimersByTimeAsync(100);
    expect(store.appendCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(store.appendCalls).toBe(2);
    // The log of two appends rebuilds the whole document.
    expect(store.text()).toBe(text(host.doc));
  });

  it("flush() appends pending edits at once", async () => {
    const store = new MemoryPersistence();
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: store, debounceMs: 10_000 });
    await host.start();
    new FakeWebViewDoc(bridge).type("abc");
    await host.flush();
    expect(store.text()).toBe("abc");
  });

  it("passes the note's plain text with each append", async () => {
    const store = new MemoryPersistence();
    const host = new DocHost({ bridge: new FakeBridge(), persistence: store });
    await host.start();
    host.doc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      host.doc.getXmlFragment(DOC_FRAGMENT_NAME).insert(0, [p]);
      const t = new Y.XmlText();
      p.insert(0, [t]);
      t.insert(0, "Cuộc họp");
    }, "app");
    await host.flush();
    expect(store.texts.at(-1)).toBe("Cuộc họp");
  });

  it("skips a stored update that cannot be read, warns, and keeps the rest", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const good = new Y.Doc();
    good.getText("t").insert(0, "kept");
    const store = new MemoryPersistence();
    store.updates = [new Uint8Array([255, 1, 2, 3]), Y.encodeStateAsUpdate(good)];
    const host = new DocHost({ bridge: new FakeBridge(), persistence: store });
    await host.start();
    expect(text(host.doc)).toBe("kept");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("loses nothing when a write fails: the next save appends both batches", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store = new MemoryPersistence();
    store.failWrites = true;
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: store });
    await host.start();
    const view = new FakeWebViewDoc(bridge);
    view.type("a");
    await vi.advanceTimersByTimeAsync(1000);
    expect(text(host.doc)).toBe("a");
    expect(warn).toHaveBeenCalled();
    store.failWrites = false;
    view.type("b");
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.text()).toBe("ab");
    warn.mockRestore();
  });
});

describe("DocHost between the web view and the network", () => {
  it("applies web view edits to its document", async () => {
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: new MemoryPersistence() });
    await host.start();
    new FakeWebViewDoc(bridge).type("from the editor");
    expect(text(host.doc)).toBe("from the editor");
  });

  it("does not echo web view edits back to the web view", async () => {
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: new MemoryPersistence() });
    await host.start();
    new FakeWebViewDoc(bridge).type("hello");
    expect(bridge.sent.filter((m) => m.type === "update")).toEqual([]);
    expect(host.doc.getText("t").length).toBe(5);
  });

  it("forwards changes that arrive from the network to the web view", async () => {
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: new MemoryPersistence() });
    await host.start();
    const view = new FakeWebViewDoc(bridge);

    const other = new Y.Doc();
    other.getText("t").insert(0, "from another device");
    Y.applyUpdate(host.doc, Y.encodeStateAsUpdate(other), "remote");

    view.applyFromApp(bridge.sent);
    expect(view.text()).toBe("from another device");
  });

  it("applyRemote forwards to the web view and stores the update as already sent", async () => {
    const bridge = new FakeBridge();
    const persistence = new MemoryPersistence();
    const remote: Uint8Array[] = [];
    const host = new DocHost({
      bridge,
      persistence: {
        ...persistence,
        load: () => [],
        append: persistence.append.bind(persistence),
        storeRemote: (u) => remote.push(u),
      },
      debounceMs: 0,
    });
    await host.start();
    const view = new FakeWebViewDoc(bridge);
    const other = new Y.Doc();
    other.getText("t").insert(0, "from another device");
    host.applyRemote(Y.encodeStateAsUpdate(other));
    view.applyFromApp(bridge.sent);
    expect(view.text()).toBe("from another device");
    await host.flush();
    expect(persistence.appendCalls).toBe(0); // not a local edit: never sent back to the server
    expect(remote).toHaveLength(1);
    // The web view echoes nothing back (its own update listener skips "remote").
    expect(text(host.doc)).toBe("from another device");
  });

  it("stop() flushes and detaches", async () => {
    const store = new MemoryPersistence();
    const bridge = new FakeBridge();
    const host = new DocHost({ bridge, persistence: store, debounceMs: 10_000 });
    await host.start();
    new FakeWebViewDoc(bridge).type("last words");
    await host.stop();
    expect(store.text()).not.toBe("");
    new FakeWebViewDoc(bridge).type("ignored");
    expect(text(host.doc)).toBe("last words");
  });
});
