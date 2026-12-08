import { describe, expect, it } from "vitest";
import { ApiClient } from "./api";
import { AiClient, contextNotes } from "./ai";
import { FakeServer } from "./fake-server";

describe("contextNotes", () => {
  it("keeps synced search hits, in order, at most 8, once each", () => {
    const hits = [
      { id: "a", version: 1 },
      { id: "b", version: 0 }, // not on the server yet: it could not be read there
      { id: "a", version: 1 },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, version: 2 })),
    ];
    expect(contextNotes(hits)).toEqual(["a", "n0", "n1", "n2", "n3", "n4", "n5", "n6"]);
    expect(contextNotes([])).toEqual([]);
  });
});

describe("AiClient", () => {
  it("sends the question trimmed and at most 8 note ids", async () => {
    const server = new FakeServer();
    server.on("POST", "/v1/ai/ask", () => ({
      status: 200,
      body: { answer: "x", notes_used: [], truncated: false, refused: false },
    }));
    const api = new ApiClient({
      baseUrl: "https://api.example.test",
      fetch: server.fetch,
      clientVersion: "1.0.0",
      platform: "android",
      accessToken: () => Promise.resolve("t"),
      onUnauthorized: () => Promise.resolve(false),
      allowHttp: false,
    });
    const ids = Array.from({ length: 12 }, (_, i) => `id${i}`);
    await new AiClient(api).ask("  what?  ", ids);
    expect(server.requests.at(-1)?.body).toEqual({ question: "what?", note_ids: ids.slice(0, 8) });
  });

  it("sends the conversation, the timezone and only the options that are on", async () => {
    const server = new FakeServer();
    server.on("POST", "/v1/ai/chat", () => ({
      status: 200,
      body: { found: false, points: [], extra: "", sources: [], refused: false },
    }));
    const api = new ApiClient({
      baseUrl: "https://api.example.test",
      fetch: server.fetch,
      clientVersion: "1.0.0",
      platform: "android",
      accessToken: () => Promise.resolve("t"),
      onUnauthorized: () => Promise.resolve(false),
      allowHttp: false,
    });
    const messages = [{ role: "user" as const, text: "q" }];
    await new AiClient(api).chat(messages);
    const plain = server.requests.at(-1)?.body as Record<string, unknown>;
    expect(plain.messages).toEqual(messages);
    expect(typeof plain.timezone).toBe("string");
    expect("note_id" in plain || "allow_extra" in plain).toBe(false);

    await new AiClient(api).chat(messages, { noteId: "n1", allowExtra: true });
    expect(server.requests.at(-1)?.body).toMatchObject({ note_id: "n1", allow_extra: true });
  });
});
