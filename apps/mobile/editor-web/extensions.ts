// Editor A (TipTap / ProseMirror) extensions for the P1 spike.
// Shared by the web view bundle and by the Node tests, so the schema is the same in both.
// Rich text per R1.AC4: headings, bold, italic, lists, checkboxes, and an image.
import Image from "@tiptap/extension-image";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import StarterKit from "@tiptap/starter-kit";
import { blockExtensions } from "./blocks";

export const baseExtensions = [
  // The editor's own undo history is off: the collaboration (Yjs) extension provides undo/redo.
  // Links: att:<id> links are file chips (P6); they never open by a tap inside the web view (the
  // app opens the file).
  StarterKit.configure({
    undoRedo: false,
    link: { openOnClick: false, autolink: true, protocols: ["att"] },
  }),
  // allowBase64: the spike embeds a sample image as a data URI (real image upload comes later).
  Image.configure({ allowBase64: true }),
  TaskList,
  TaskItem.configure({ nested: true }),
  ...blockExtensions,
];
