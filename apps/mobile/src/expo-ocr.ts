/** The app's text recognizer (P12): expo-text-extractor (ML Kit on Android, Vision on iOS). */
import { extractTextFromImage, isSupported } from "expo-text-extractor";
import type { TextRecognizer } from "./ocr";

export const systemRecognizer: TextRecognizer | null = isSupported
  ? { recognize: async (uri) => (await extractTextFromImage(uri)).join("\n") }
  : null;
