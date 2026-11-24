/**
 * The speech modules behind the voice flow (P7): expo-speech-recognition (the phone's own
 * recognizer; needs a development build) and expo-speech (reading aloud).
 */
import * as Speech from "expo-speech";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import type { PermissionState, Recognizer } from "./voice";
import { LOCALES, speechChunks, type VoiceLang } from "./voice";

const state = (r: { granted: boolean; canAskAgain?: boolean; status?: string }): PermissionState =>
  r.granted ? "granted" : r.status === "undetermined" ? "undetermined" : "denied";

export const expoRecognizer: Recognizer = {
  available: () => {
    try {
      return ExpoSpeechRecognitionModule.isRecognitionAvailable();
    } catch {
      return false; // the module is missing (Expo Go): voice is unavailable, nothing else changes
    }
  },
  permission: async () => state(await ExpoSpeechRecognitionModule.getPermissionsAsync()),
  requestPermission: async () => state(await ExpoSpeechRecognitionModule.requestPermissionsAsync()),
  supportsOnDevice: () => {
    try {
      return ExpoSpeechRecognitionModule.supportsOnDeviceRecognition();
    } catch {
      return false;
    }
  },
  start: ({ lang, onDevice }) =>
    ExpoSpeechRecognitionModule.start({
      lang,
      interimResults: true,
      continuous: false,
      addsPunctuation: true,
      requiresOnDeviceRecognition: onDevice,
    }),
  stop: () => ExpoSpeechRecognitionModule.stop(),
  abort: () => ExpoSpeechRecognitionModule.abort(),
  on: (events) => {
    const subs = [
      ExpoSpeechRecognitionModule.addListener("result", (e) =>
        events.result(e.results[0]?.transcript ?? "", e.isFinal),
      ),
      ExpoSpeechRecognitionModule.addListener("error", (e) => events.error(e.error)),
      ExpoSpeechRecognitionModule.addListener("end", () => events.end()),
    ];
    return () => subs.forEach((s) => s.remove());
  },
};

/** Reads text aloud in the app's language, piece by piece; onEnd runs when it finishes or stops. */
export function readAloud(text: string, lang: VoiceLang, onEnd: () => void): () => void {
  const pieces = speechChunks(text);
  let stopped = false;
  const next = (i: number) => {
    if (stopped || i >= pieces.length) {
      onEnd();
      return;
    }
    Speech.speak(pieces[i]!, {
      language: LOCALES[lang],
      onDone: () => next(i + 1),
      onStopped: () => onEnd(),
      onError: () => onEnd(),
    });
  };
  next(0);
  return () => {
    stopped = true;
    void Speech.stop();
  };
}
