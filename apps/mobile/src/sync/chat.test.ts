import { describe, expect, it } from "vitest";
import {
  citation,
  MAX_CHAT_MESSAGES,
  MAX_HISTORY_CHARS,
  MAX_QUESTION_CHARS,
  replyText,
  requestsLeft,
  sourceOf,
  wireMessages,
  type ChatReply,
  type ChatTurn,
} from "./chat";

const u = (text: string, extra: Partial<ChatTurn> = {}): ChatTurn => ({
  id: text,
  role: "user",
  text,
  ...extra,
});
const a = (text: string, extra: Partial<ChatTurn> = {}): ChatTurn => ({
  id: text,
  role: "assistant",
  text,
  ...extra,
});

describe("wireMessages", () => {
  it("sends the turns in order, trimmed", () => {
    expect(wireMessages([u(" một "), a("hai"), u("ba")])).toEqual([
      { role: "user", text: "một" },
      { role: "assistant", text: "hai" },
      { role: "user", text: "ba" },
    ]);
  });

  it("leaves out an answer that failed and keeps the alternation", () => {
    // the first question got no answer; only the later question is sent
    expect(wireMessages([u("one"), a("x", { failed: true }), u("two")])).toEqual([
      { role: "user", text: "two" },
    ]);
  });

  it("cuts long text to what the server takes", () => {
    const out = wireMessages([
      u("q".repeat(MAX_QUESTION_CHARS + 50)),
      a("a".repeat(5000)),
      u("ok"),
    ]);
    expect([...(out[0]?.text ?? "")]).toHaveLength(MAX_QUESTION_CHARS);
    expect([...(out[1]?.text ?? "")]).toHaveLength(MAX_HISTORY_CHARS);
  });

  it("keeps the newest turns when there are too many, starting with a question", () => {
    const turns: ChatTurn[] = [];
    for (let i = 0; i < 9; i++) turns.push(u(`q${i}`), a(`a${i}`));
    turns.push(u("last"));
    const out = wireMessages(turns);
    expect(out.length).toBeLessThanOrEqual(MAX_CHAT_MESSAGES);
    expect(out[0]?.role).toBe("user");
    expect(out.at(-1)).toEqual({ role: "user", text: "last" });
    for (let i = 1; i < out.length; i++) expect(out[i]?.role).not.toBe(out[i - 1]?.role);
  });

  it("sends nothing for no usable turns", () => {
    expect(wireMessages([])).toEqual([]);
    expect(wireMessages([a("alone")])).toEqual([]);
    expect(wireMessages([u("   ")])).toEqual([]);
  });
});

const reply: ChatReply = {
  found: true,
  points: [
    { text: "Đã gọi phòng khám.", quote: "gọi phòng khám", sources: [1] },
    { text: "Còn hai việc.", quote: "2 not done yet", sources: [1, 2] },
  ],
  extra: "Nên khám định kỳ.",
  sources: [
    { n: 1, note_id: "n1", title: "Nha sĩ" },
    { n: 2, note_id: "n2", title: "Tuần này" },
  ],
  refused: false,
};

describe("replyText", () => {
  it("is the points only: what the AI added of its own is not sent back as if from the notes", () => {
    expect(replyText(reply)).toBe("- Đã gọi phòng khám.\n- Còn hai việc.");
    expect(replyText(reply)).not.toContain("khám định kỳ");
  });
  it("says so when nothing was found", () => {
    expect(replyText({ ...reply, found: false, points: [], sources: [] })).toContain(
      "nothing found",
    );
  });
});

describe("requestsLeft", () => {
  it("is what remains of the daily cap, never below 0, and null without a cap", () => {
    expect(requestsLeft({ requests: 3, request_cap: 20 })).toBe(17);
    expect(requestsLeft({ requests: 25, request_cap: 20 })).toBe(0);
    expect(requestsLeft({ requests: 0, request_cap: 0 })).toBeNull();
  });
});

describe("citations", () => {
  it("writes the numbers of the notes a point cites and finds the note of a number", () => {
    expect(citation(reply.points[1]!)).toBe("[1] [2]");
    expect(sourceOf(reply, 2)?.title).toBe("Tuần này");
    expect(sourceOf(reply, 3)).toBeUndefined();
  });
});
