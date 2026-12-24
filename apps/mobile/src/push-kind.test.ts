import { expect, it } from "vitest";
import { pushKind } from "./push-kind";

it("finds what a push is for in every shape the system uses", () => {
  expect(pushKind({ kind: "sync" })).toBe("sync");
  expect(pushKind({ dataString: '{"kind":"sync"}' })).toBe("sync");
  expect(pushKind({ body: '{"kind":"notice"}' })).toBe("notice");
  expect(pushKind({ body: { kind: "sync" } })).toBe("sync");
  expect(pushKind({ dataString: "not json", body: "a text" })).toBeNull();
  expect(pushKind({ kind: "other" })).toBeNull();
  expect(pushKind(null)).toBeNull();
  // the app's own reminders carry other data
  expect(pushKind({ taskId: "1", noteId: "" })).toBeNull();
});
