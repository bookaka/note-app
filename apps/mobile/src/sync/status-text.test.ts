import { describe, expect, it } from "vitest";
import { statusKey, warningKey } from "./status-text";

describe("status texts", () => {
  it("map every status and the known warning codes", () => {
    expect(statusKey("synced")).toBe("syncSynced");
    expect(statusKey("syncing")).toBe("syncSyncing");
    expect(statusKey("offline")).toBe("syncOffline");
    expect(statusKey("session_ended")).toBe("syncSessionEnded");
    expect(statusKey("update_needed")).toBe("syncUpdateNeeded");
    expect(statusKey("signed_out")).toBeNull();
    expect(warningKey("folder_unavailable")).toBe("warningFolderUnavailable");
    expect(warningKey("folder_cycle")).toBe("warningFolderCycle");
    expect(warningKey("note_purged")).toBe("warningGone");
    expect(warningKey("forbidden_or_missing")).toBe("warningGone");
    expect(warningKey("id_unavailable")).toBe("warningOther");
  });
});
