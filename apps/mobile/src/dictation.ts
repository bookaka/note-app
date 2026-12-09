/**
 * Dictation glue: a recognized phrase as an editor command. The listening itself is in
 * src/voice/ (P7: expo-speech-recognition, which needs a development build).
 */
import { MAX_INSERT_TEXT_CHARS, type BridgeMessage } from "@note/shared";

/** Turn a recognised phrase into a bridge message, or null if there is nothing to insert. */
export function transcriptToMessage(transcript: string): BridgeMessage | null {
  const text = transcript.trim().slice(0, MAX_INSERT_TEXT_CHARS);
  if (text.length === 0) return null;
  // A space before the phrase keeps dictated words from sticking to the previous word.
  return { type: "command", command: { name: "insertText", text: " " + text } };
}
