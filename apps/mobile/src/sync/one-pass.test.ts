import { describe, expect, it } from "vitest";
import { appSyncs, headlessDone, syncOnce } from "./one-pass";

describe("one sync at a time", () => {
  it("uses the app's sync when the app runs, and one pass of its own when it does not", async () => {
    const calls: string[] = [];
    let finish = () => {};
    const alone = () => {
      calls.push("alone");
      return new Promise<void>((r) => (finish = r));
    };
    const first = syncOnce(alone);
    const second = syncOnce(alone);
    expect(calls).toEqual(["alone"]);

    // the app starts meanwhile: it waits for that pass
    let opened = false;
    const opening = headlessDone().then(() => (opened = true));
    await Promise.resolve();
    expect(opened).toBe(false);
    finish();
    await Promise.all([first, second, opening]);
    expect(opened).toBe(true);

    const stop = appSyncs(() => {
      calls.push("app");
      return Promise.resolve();
    });
    await syncOnce(alone);
    expect(calls).toEqual(["alone", "app"]);
    stop();
    void syncOnce(alone);
    expect(calls).toEqual(["alone", "app", "alone"]);
    finish();
  });

  it("lets the app open when the pass failed", async () => {
    await expect(syncOnce(() => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    await headlessDone();
  });
});
