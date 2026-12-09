/**
 * "Scan to a note" on the phone: a photo (camera or library) is read on the device and becomes a
 * note with its text and the photo. Without a recognizer (a phone that lacks one) the note holds
 * just the photo. Nothing leaves the phone for this; the note syncs like any other.
 */
import { randomUUID } from "expo-crypto";
import { CameraDeniedError, pickImage, type PickedFile } from "./attachment-files";
import { systemRecognizer } from "./expo-ocr";
import { scanBlocks, scanBody, scanTitle, type ScanBlock } from "./scan";
import type { LocalStore } from "./store";

export { CameraDeniedError };

export interface Scanned {
  id: string;
  picked: PickedFile;
  /** What was read, "" when nothing was found or the phone has no recognizer. */
  text: string;
  blocks: ScanBlock[];
}

/** Takes or picks a photo and reads it; null when the person cancels. */
export async function scanPhoto(source: "camera" | "library"): Promise<Scanned | null> {
  const id = randomUUID();
  const picked = await pickImage(id, source);
  if (!picked) return null;
  let text = "";
  try {
    text = systemRecognizer ? await systemRecognizer.recognize(picked.localUri) : "";
  } catch {
    // an unreadable photo still becomes a note with the picture
  }
  return { id, picked, text, blocks: scanBlocks(text) };
}

/** A new note from a scan: title from its first line, text as blocks, the photo under it. */
export function noteFromScan(
  store: LocalStore,
  s: Scanned,
  where: { folderId: string | null; tags: string[] },
): string {
  const { title, rest } = scanTitle(s.blocks);
  const note = store.createNote({ title, folderId: where.folderId, tags: where.tags });
  const body = scanBody(rest, s.id);
  store.appendBody(note.id, body.update, body.text);
  store.addAttachment({ ...s.picked, id: s.id, noteId: note.id });
  // the text is already in the note, so the background reader need not read the photo again
  store.setOcrText(note.id, s.id, s.text);
  return note.id;
}
