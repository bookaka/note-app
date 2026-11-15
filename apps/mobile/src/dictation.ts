/**
 * Dictation glue (P1 spike). The speech module itself (`expo-speech-recognition`) needs a
 * development build and is NOT installed yet; this file only holds the parts that do not depend on it.
 */
import { MAX_INSERT_TEXT_CHARS, type BridgeMessage } from "@note/shared";

export type SpeechPermission = "granted" | "denied" | "undetermined";

/** Turn a recognised phrase into a bridge message, or null if there is nothing to insert. */
export function transcriptToMessage(transcript: string): BridgeMessage | null {
  const text = transcript.trim().slice(0, MAX_INSERT_TEXT_CHARS);
  if (text.length === 0) return null;
  // A space before the phrase keeps dictated words from sticking to the previous word.
  return { type: "command", command: { name: "insertText", text: " " + text } };
}

/** What to tell the user for each permission result. The editor keeps working in every case. */
export function permissionNotice(permission: SpeechPermission): string | null {
  if (permission === "granted") return null;
  if (permission === "denied") {
    return "Microphone or speech permission was denied. You can still type; allow it in Settings to dictate.";
  }
  return "Dictation needs microphone and speech permission.";
}
