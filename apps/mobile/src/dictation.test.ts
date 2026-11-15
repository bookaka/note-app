import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { MAX_INSERT_TEXT_CHARS } from "@note/shared";
import { baseExtensions } from "../editor-web/extensions";
import { insertTextTransaction } from "../editor-web/insert-text";
import { permissionNotice, transcriptToMessage } from "./dictation";

const schema = getSchema(baseExtensions);

function stateWith(text: string, cursorAt: number): EditorState {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const state = EditorState.create({ doc });
  return state.apply(state.tr.setSelection(TextSelection.create(doc, cursorAt)));
}

describe("insertTextTransaction", () => {
  it("puts text at the cursor without overwriting existing text", () => {
    const state = stateWith("hello world", 7); // cursor after "hello "
    const next = state.apply(insertTextTransaction(state, "đẹp ")!);
    expect(next.doc.textContent).toBe("hello đẹp world");
  });

  it("inserts at the end and the start", () => {
    const atEnd = stateWith("abc", 4);
    expect(atEnd.apply(insertTextTransaction(atEnd, "xyz")!).doc.textContent).toBe("abcxyz");
    const atStart = stateWith("abc", 1); // position 1 = start of the paragraph
    expect(atStart.apply(insertTextTransaction(atStart, "xyz")!).doc.textContent).toBe("xyzabc");
  });

  it("treats the text as plain text, not HTML", () => {
    const state = stateWith("a", 2);
    const next = state.apply(insertTextTransaction(state, "<b>x</b>")!);
    expect(next.doc.textContent).toBe("a<b>x</b>");
  });

  it("keeps one phrase in one paragraph", () => {
    const state = stateWith("a", 2);
    const next = state.apply(insertTextTransaction(state, "one\ntwo")!);
    expect(next.doc.childCount).toBe(1);
    expect(next.doc.textContent).toBe("aone two");
  });

  it("does nothing for an empty phrase", () => {
    expect(insertTextTransaction(stateWith("a", 2), "")).toBeNull();
  });
});

describe("transcriptToMessage", () => {
  it("makes an insertText command with a leading space", () => {
    expect(transcriptToMessage("  xin chào ")).toEqual({
      type: "command",
      command: { name: "insertText", text: " xin chào" },
    });
  });

  it("returns null for silence", () => {
    expect(transcriptToMessage("   ")).toBeNull();
  });

  it("caps very long phrases", () => {
    const message = transcriptToMessage("a".repeat(MAX_INSERT_TEXT_CHARS + 50));
    expect(message?.type === "command" && message.command.name === "insertText").toBe(true);
    if (message?.type === "command" && message.command.name === "insertText") {
      expect(message.command.text.length).toBeLessThanOrEqual(MAX_INSERT_TEXT_CHARS + 1);
    }
  });
});

describe("permissionNotice", () => {
  it("says nothing when granted and explains when denied", () => {
    expect(permissionNotice("granted")).toBeNull();
    expect(permissionNotice("denied")).toMatch(/denied/);
    expect(permissionNotice("undetermined")).toMatch(/permission/);
  });
});
