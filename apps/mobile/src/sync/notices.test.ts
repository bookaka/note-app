import { describe, expect, it } from "vitest";
import { translate } from "../i18n";
import { ApiClient } from "./api";
import { FakeServer } from "./fake-server";
import { fetchNotices, markRead, noticeMessage, type Notice } from "./notices";

const NOTE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COPY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function api(server: FakeServer) {
  return new ApiClient({
    baseUrl: "https://api.example.test",
    fetch: server.fetch,
    clientVersion: "1.0.0",
    platform: "android",
    accessToken: () => Promise.resolve("token"),
    onUnauthorized: () => Promise.resolve(false),
    allowHttp: false,
  });
}

const notice = (o: Partial<Notice> = {}): Notice => ({
  id: "n1",
  kind: "edit_to_deleted_note",
  note_id: NOTE,
  payload: { recovered_note_id: COPY },
  created_at: "2026-11-15T03:00:00Z",
  read_at: null,
  ...o,
});

describe("notices", () => {
  it("fetches the unread notices and marks one read", async () => {
    const server = new FakeServer();
    server.on("GET", "/v1/notices", (req) => ({
      status: 200,
      body: { items: req.query.get("unread") === "true" ? [notice()] : [] },
    }));
    server.on("POST", "/v1/notices/:id/read", () => ({ status: 204 }));
    const client = api(server);
    const list = await fetchNotices(client);
    expect(list).toEqual([notice()]);
    await markRead(client, "n1");
    expect(server.requests.at(-1)).toMatchObject({ method: "POST", path: "/v1/notices/n1/read" });
  });

  it("an edit to a deleted note names the note when its title is known, in both languages", () => {
    const titles: Record<string, string> = { [NOTE]: "Shopping" };
    const m = noticeMessage(notice(), (id) => titles[id]);
    expect(m).toEqual({
      key: "noticeEditToDeleted",
      params: { title: "Shopping" },
      openNoteId: COPY,
    });
    expect(translate("en", m.key, m.params)).toContain("Shopping");
    expect(translate("vi", m.key, m.params)).toContain("Shopping");
    const untitled = noticeMessage(notice(), () => undefined);
    expect(untitled.key).toBe("noticeEditToDeletedUntitled");
    expect(translate("vi", untitled.key, untitled.params)).not.toBe("");
  });

  it("an unknown kind gets a generic text", () => {
    const m = noticeMessage(notice({ kind: "something_new", payload: {} }), () => undefined);
    expect(m).toEqual({ key: "noticeGeneric", params: {}, openNoteId: NOTE });
    expect(translate("en", m.key)).not.toBe("");
  });
});
