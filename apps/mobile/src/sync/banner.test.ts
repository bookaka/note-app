import { describe, expect, it } from "vitest";
import { bannerOf, saveStateKey } from "./banner";

const s = (kind: Parameters<typeof bannerOf>[0]["kind"], waiting = 0) => ({ kind, waiting });

describe("the sync banner", () => {
  it("says nothing when all is well, or when a sync is short", () => {
    expect(bannerOf(s("synced"), false)).toBeNull();
    expect(bannerOf(s("syncing"), false)).toBeNull();
    expect(bannerOf(s("syncing", 2), false)).toBeNull();
    expect(bannerOf(s("signed_out"), true)).toBeNull();
  });

  it("offline offers a retry and counts the waiting changes", () => {
    expect(bannerOf(s("offline"), false)).toMatchObject({
      key: "syncBannerOffline",
      action: "retry",
      count: 0,
    });
    expect(bannerOf(s("offline", 3), false)).toMatchObject({
      key: "syncBannerOfflineCount",
      count: 3,
    });
  });

  it("an ended sign-in and an old app each ask for their own action", () => {
    expect(bannerOf(s("session_ended"), false)).toMatchObject({
      action: "sign-in",
      tone: "warn",
    });
    expect(bannerOf(s("update_needed"), false)).toMatchObject({ action: "update" });
  });

  it("changes that stay unsent for a while are reported", () => {
    expect(bannerOf(s("syncing", 4), true)).toMatchObject({
      key: "syncBannerPending",
      count: 4,
    });
    expect(bannerOf(s("synced"), true)).toBeNull();
  });

  it("an open note shows whether it is safe", () => {
    expect(saveStateKey(s("offline", 1))).toBe("noteSavedOffline");
    expect(saveStateKey(s("syncing", 2))).toBe("noteSending");
    expect(saveStateKey(s("synced"))).toBe("noteSynced");
    expect(saveStateKey(s("syncing"))).toBeNull();
    expect(saveStateKey(s("signed_out"))).toBeNull();
  });
});
