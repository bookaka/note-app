/** Opens the app's store on the device. */
import { randomUUID } from "expo-crypto";
import { openExpoDb } from "./expo-db";
import { LocalStore } from "./index";

export function openLocalStore(): LocalStore {
  return new LocalStore(openExpoDb("notes.db"), { newId: randomUUID });
}
