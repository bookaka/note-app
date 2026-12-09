/** The app's text recognizer (P12): expo-text-extractor (ML Kit on Android, Vision on iOS),
 * with Vietnamese marks repaired (see vi-fix.ts). */
import { extractTextFromImage, isSupported } from "expo-text-extractor";
import type { TextRecognizer } from "./ocr";
import { fixVietnamese } from "./vi-fix";

export const systemRecognizer: TextRecognizer | null = isSupported
  ? { recognize: async (uri) => fixVietnamese((await extractTextFromImage(uri)).join("\n")) }
  : null;
