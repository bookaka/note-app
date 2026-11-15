// Insert plain text at the cursor (used for dictation). Works on a ProseMirror state, so it can be
// tested without a browser. The text is inserted as plain text, never parsed as HTML.
import { EditorState, type Transaction } from "@tiptap/pm/state";

/** Put `text` at the cursor. Existing text is kept; only a selected range is replaced. */
export function insertTextTransaction(state: EditorState, text: string): Transaction | null {
  // Line breaks inside a dictated phrase become single spaces so one phrase stays in one paragraph.
  const clean = text.replace(/\s*[\r\n]+\s*/g, " ");
  if (clean.length === 0) return null;
  return state.tr.insertText(clean).scrollIntoView();
}
