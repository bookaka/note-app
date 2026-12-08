import { describe, expect, it } from "vitest";
import type { ChatReply, ChatTurn } from "./chat";
import {
  historyScope,
  MAX_KEPT_TURNS,
  parseHistory,
  trimTurns,
  withConversation,
} from "./chat-history";

const reply: ChatReply = { found: true, points: [], extra: "", sources: [], refused: false };
const u = (text: string): ChatTurn => ({ id: text, role: "user", text });
const a = (text: string): ChatTurn => ({ id: text, role: "assistant", text, reply });

describe("chat history", () => {
  it("keys a conversation by the note it is about", () => {
    expect(historyScope(undefined)).toBe("all");
    expect(historyScope("n1")).toBe("note:n1");
  });

  it("round-trips a conversation", () => {
    const raw = withConversation(null, "all", [u("q"), a("r")]);
    expect(parseHistory(raw).all).toEqual([u("q"), a("r")]);
  });

  it("does not keep a failed answer, and removes an emptied conversation", () => {
    const failed: ChatTurn = { id: "f", role: "assistant", text: "x", failed: true };
    const raw = withConversation(null, "all", [u("q"), failed]);
    expect(parseHistory(raw).all).toEqual([u("q")]);
    expect(parseHistory(withConversation(raw, "all", []))).toEqual({});
  });

  it("keeps other conversations when one changes", () => {
    const raw = withConversation(withConversation(null, "all", [u("a")]), "note:1", [u("b")]);
    expect(Object.keys(parseHistory(raw)).sort()).toEqual(["all", "note:1"]);
  });

  it("cuts to the newest turns, starting with a question", () => {
    const turns: ChatTurn[] = [];
    for (let i = 0; i < 20; i++) turns.push(u(`q${i}`), a(`a${i}`));
    const out = trimTurns(turns);
    expect(out.length).toBeLessThanOrEqual(MAX_KEPT_TURNS);
    expect(out[0]?.role).toBe("user");
    expect(out.at(-1)?.text).toBe("a19");
  });

  it("trusts nothing it reads", () => {
    expect(parseHistory("not json")).toEqual({});
    expect(parseHistory("[1,2]")).toEqual({});
    expect(parseHistory(JSON.stringify({ all: "x", n: [{ id: 1 }, u("ok")] }))).toEqual({
      n: [u("ok")],
    });
    // an assistant turn whose answer is malformed is dropped
    const bad = { id: "z", role: "assistant", text: "t", reply: { found: "yes" } };
    expect(parseHistory(JSON.stringify({ all: [u("q"), bad] }))).toEqual({ all: [u("q")] });
  });
});
