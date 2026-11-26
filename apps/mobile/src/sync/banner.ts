/**
 * What the sync banner says (pure: the app and the web both use it). The banner is for the states a
 * person has to know about: offline (with how many changes wait), a sign-in that ended, an app too
 * old to sync, and changes that stay unsent for a while. A short "syncing" is not shown: it would
 * only flicker.
 */
import type { MessageKey } from "../i18n";
import type { SyncStatus } from "./loop";

export type BannerAction = "retry" | "sign-in" | "update";

export interface Banner {
  key: MessageKey;
  /** The number the text mentions ({count}), 0 when it has none. */
  count: number;
  action: BannerAction;
  actionKey: MessageKey;
  tone: "info" | "warn";
}

/** How long changes may wait while "syncing" before the banner says so. */
export const PENDING_SHOWN_AFTER_MS = 8_000;

/** @param pendingLong true when changes have been waiting for PENDING_SHOWN_AFTER_MS or more */
export function bannerOf(status: SyncStatus, pendingLong: boolean): Banner | null {
  switch (status.kind) {
    case "offline":
      return {
        key: status.waiting > 0 ? "syncBannerOfflineCount" : "syncBannerOffline",
        count: status.waiting,
        action: "retry",
        actionKey: "syncRetry",
        tone: "info",
      };
    case "session_ended":
      return {
        key: "syncSessionEnded",
        count: 0,
        action: "sign-in",
        actionKey: "syncSignInAgain",
        tone: "warn",
      };
    case "update_needed":
      return {
        key: "syncUpdateNeeded",
        count: 0,
        action: "update",
        actionKey: "syncUpdate",
        tone: "warn",
      };
    case "syncing":
    case "synced":
      if (status.waiting > 0 && pendingLong) {
        return {
          key: "syncBannerPending",
          count: status.waiting,
          action: "retry",
          actionKey: "syncRetry",
          tone: "info",
        };
      }
      return null;
    default:
      return null;
  }
}

/** The small "is it safe" line of an open note: saved on this device, or still to be sent. */
export function saveStateKey(status: SyncStatus): MessageKey | null {
  if (status.kind === "signed_out") return null;
  if (status.kind === "offline") return "noteSavedOffline";
  if (status.waiting > 0) return "noteSending";
  if (status.kind === "synced") return "noteSynced";
  return null;
}
