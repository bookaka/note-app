/** Opens the app's store on the device. */
import { randomUUID } from "expo-crypto";
import { openExpoDb } from "./expo-db";
import { LocalStore } from "./index";

export function openLocalStore(): LocalStore {
  return new LocalStore(openExpoDb("notes.db"), { newId: randomUUID });
}

let shared: LocalStore | null = null;

/**
 * The one store of this JS runtime: the app's screens and the Android widget task (P12) use the
 * same instance, so a to-do checked on the widget shows in the app at once.
 */
export function sharedStore(): LocalStore {
  return (shared ??= openLocalStore());
}
