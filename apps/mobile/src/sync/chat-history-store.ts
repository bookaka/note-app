import * as FileSystem from "expo-file-system/legacy";
import type { ChatTurn } from "./chat";
import { parseHistory, withConversation } from "./chat-history";

const FILE = () => `${FileSystem.documentDirectory ?? ""}chat-history.json`;

async function read(): Promise<string | null> {
  try {
    return await FileSystem.readAsStringAsync(FILE());
  } catch {
    return null; // not written yet
  }
}

/** The kept conversation of a scope (see historyScope); empty when there is none. */
export async function loadConversation(scope: string): Promise<ChatTurn[]> {
  return parseHistory(await read())[scope] ?? [];
}

/** Keeps `turns` as the conversation of a scope (an empty list forgets it). Never throws. */
export async function saveConversation(scope: string, turns: ChatTurn[]): Promise<void> {
  try {
    await FileSystem.writeAsStringAsync(FILE(), withConversation(await read(), scope, turns));
  } catch {
    // the history is a convenience; failing to keep it must not break the chat
  }
}

/** Forgets every kept conversation (on sign-out). */
export async function clearConversations(): Promise<void> {
  await FileSystem.deleteAsync(FILE(), { idempotent: true }).catch(() => undefined);
}
