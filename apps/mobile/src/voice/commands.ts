/**
 * Voice commands (P7, R6.AC2): create a note, find a note, read a note aloud. Matched on the device
 * (04-design), in Vietnamese and English, without diacritics, so "tao ghi chu" and "tạo ghi chú"
 * both work whatever the recognizer returns. The rest of the phrase is kept as the user said it.
 */
import { fold } from "../store/text";

export type VoiceCommand =
  | { kind: "create"; title: string }
  | { kind: "find"; query: string }
  | { kind: "read"; query: string };

/** Leading phrases, folded, longest first within each command (so "tao ghi chu moi" wins over "tao ghi chu"). */
const PATTERNS: { kind: VoiceCommand["kind"]; phrases: string[] }[] = [
  {
    kind: "create",
    phrases: [
      "tao ghi chu moi",
      "tao mot ghi chu",
      "tao ghi chu",
      "ghi chu moi",
      "them ghi chu",
      "create a new note",
      "create a note",
      "create note",
      "new note",
      "add a note",
      "add note",
    ],
  },
  {
    kind: "find",
    phrases: [
      "tim kiem ghi chu",
      "tim ghi chu",
      "tim kiem",
      "tim",
      "search for",
      "search notes for",
      "search",
      "find notes about",
      "find a note about",
      "find note",
      "find",
    ],
  },
  {
    kind: "read",
    phrases: [
      "doc ghi chu",
      "doc to ghi chu",
      "doc to",
      "doc",
      "read the note",
      "read note",
      "read aloud",
      "read out",
      "read",
    ],
  },
];

/** Separators the recognizer may put after the command words. */
const LEAD = /^[\s,.:;!?-]+/;

/**
 * The command in a recognized phrase, or null when it is not one (the caller says "say a command").
 * Words after the command phrase keep their original letters and diacritics.
 */
export function parseVoiceCommand(spoken: string): VoiceCommand | null {
  const original = spoken.trim();
  // Punctuation the recognizer adds ("Ghi chú mới: …") does not stop a match.
  const folded = fold(original.replace(/[,.:;!?]+/g, " "));
  if (!folded) return null;
  for (const { kind, phrases } of PATTERNS) {
    for (const phrase of [...phrases].sort((a, b) => b.length - a.length)) {
      if (folded !== phrase && !folded.startsWith(phrase + " ")) continue;
      const rest = restAfter(original, phrase.split(" ").length)
        .replace(LEAD, "")
        .replace(/[.!?]+$/, "");
      if (kind === "create") return { kind, title: rest };
      if (!rest) return null; // "find" or "read" without what: not a command
      return kind === "find" ? { kind, query: rest } : { kind, query: rest };
    }
  }
  return null;
}

/** The original text after its first n words. */
function restAfter(text: string, n: number): string {
  const words = text.split(/\s+/);
  return words.slice(n).join(" ").trim();
}
