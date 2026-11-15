/** The catalog messages for the sync status line and for sync warnings. */
import type { MessageKey } from "../i18n";
import type { SyncStatusKind } from "./loop";

/** The status line's message, or null when there is nothing to say (signed out). */
export function statusKey(kind: SyncStatusKind): MessageKey | null {
  switch (kind) {
    case "synced":
      return "syncSynced";
    case "syncing":
      return "syncSyncing";
    case "offline":
      return "syncOffline";
    case "session_ended":
      return "syncSessionEnded";
    case "update_needed":
      return "syncUpdateNeeded";
    default:
      return null;
  }
}

/** The message for a refused change, by the server's error code. */
export function warningKey(code: string): MessageKey {
  if (code === "folder_unavailable") return "warningFolderUnavailable";
  if (code === "folder_cycle") return "warningFolderCycle";
  if (code === "note_purged" || code === "folder_purged" || code === "forbidden_or_missing") {
    return "warningGone";
  }
  return "warningOther";
}
