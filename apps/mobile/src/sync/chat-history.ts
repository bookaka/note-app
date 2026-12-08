/**
 * The last conversation of the notes chat, kept on the device so leaving the screen does not lose
 * it. It holds the person's questions and the checked answers (with the quotes of their notes), so
 * it stays on the device only, is cut short, and is removed when the person signs out. Reading
 * trusts nothing: whatever is stored is checked again, and anything odd is dropped.
 */
import type { ChatReply, ChatTurn } from "./chat";

/** Turns kept per conversation (the server reads the last 12 anyway). */
export const MAX_KEPT_TURNS = 24;

/** The key of a conversation: one for all the notes, one for each note asked about. */
export function historyScope(noteId: string | undefined): string {
  return noteId ? `note:${noteId}` : "all";
}

type Stored = Record<string, ChatTurn[]>;

function isReply(v: unknown): v is ChatReply {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.found === "boolean" &&
    Array.isArray(r.points) &&
    Array.isArray(r.sources) &&
    typeof r.extra === "string"
  );
}

function cleanTurn(v: unknown): ChatTurn | null {
  if (typeof v !== "object" || v === null) return null;
  const t = v as Record<string, unknown>;
  if (typeof t.id !== "string" || typeof t.text !== "string") return null;
  if (t.role === "user") return { id: t.id, role: "user", text: t.text };
  if (t.role === "assistant" && isReply(t.reply)) {
    return { id: t.id, role: "assistant", text: t.text, reply: t.reply };
  }
  return null; // a failed answer is not worth keeping
}

/** Parses what was stored; anything unreadable gives an empty store. */
export function parseHistory(raw: string | null | undefined): Stored {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return {};
  const out: Stored = {};
  for (const [scope, turns] of Object.entries(data as Record<string, unknown>)) {
    if (!Array.isArray(turns)) continue;
    const kept = turns.map(cleanTurn).filter((t): t is ChatTurn => t !== null);
    if (kept.length > 0) out[scope] = trimTurns(kept);
  }
  return out;
}

/** The newest turns, starting with a question. */
export function trimTurns(turns: ChatTurn[]): ChatTurn[] {
  let kept = turns.slice(-MAX_KEPT_TURNS);
  while (kept.length > 0 && kept[0]?.role !== "user") kept = kept.slice(1);
  return kept;
}

/** The text to store after `turns` replaced the conversation of `scope` (empty turns remove it). */
export function withConversation(
  raw: string | null | undefined,
  scope: string,
  turns: ChatTurn[],
): string {
  const all = parseHistory(raw);
  const kept = trimTurns(turns.filter((t) => !t.failed));
  if (kept.length === 0) delete all[scope];
  else all[scope] = kept;
  // at most a few conversations: the chat is a convenience, not an archive
  const scopes = Object.keys(all);
  for (const old of scopes.slice(0, Math.max(0, scopes.length - 10))) delete all[old];
  return JSON.stringify(all);
}
