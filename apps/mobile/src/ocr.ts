/**
 * Reading text in images on this device (P12), so a photo of a receipt or a whiteboard can be
 * found by what it says. Nothing leaves the phone. The recognizer is a strategy: the system's
 * (ML Kit on Android, Vision on iOS) in the app, a fake in tests; a phone without one simply
 * skips it. Images are read a few at a time after store changes; a failed image is marked done
 * with no text, so it is not retried forever.
 */
import type { LocalStore } from "./store";

export interface TextRecognizer {
  recognize(uri: string): Promise<string>;
}

const BATCH = 3;

/** Reads the pending images (a few per call); returns how many were read. */
export async function runOcr(
  store: LocalStore,
  recognizer: TextRecognizer | null,
): Promise<number> {
  if (!recognizer) return 0;
  let done = 0;
  for (const img of store.pendingOcr(BATCH)) {
    let text = "";
    try {
      text = await recognizer.recognize(img.localUri);
    } catch {
      // unreadable image: keep it out of the queue
    }
    store.setOcrText(img.noteId, img.id, text);
    done++;
  }
  return done;
}
