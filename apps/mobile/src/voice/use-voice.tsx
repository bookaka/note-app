/**
 * The voice flow for screens (P7): one VoiceController for the app, the consent dialog before the
 * first use, and a clear message for every way listening can end without text. Every message says
 * what still works, so a refusal never blocks the app (BR9).
 */
import { useMemo, useState } from "react";
import { Alert, Linking } from "react-native";
import type { MessageKey } from "../i18n";
import { useStore, useT } from "../store/provider";
import { expoRecognizer } from "./expo-voice";
import { VoiceController, type VoiceOutcome } from "./voice";

let shared: VoiceController | null = null;
const langRef: { current: "vi" | "en" } = { current: "en" };

const MESSAGES: Partial<Record<VoiceOutcome["kind"], MessageKey>> = {
  needsNetwork: "voiceNeedsNetwork",
  didNotHear: "voiceDidNotHear",
  unavailable: "voiceUnavailable",
  busy: "voiceBusy",
};

export function useVoice() {
  const store = useStore();
  const { t, lang } = useT();
  const voice = useMemo(
    () =>
      (shared ??= new VoiceController({
        recognizer: expoRecognizer,
        consent: {
          given: () => store.getSetting("voiceConsent") === "1",
          give: () => store.setSetting("voiceConsent", "1"),
        },
        // The app's language (the chosen one, or the phone's): Vietnamese or English (R6.AC5).
        lang: () => langRef.current,
      })),
    [store],
  );
  langRef.current = lang;
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");

  /** Listens for one phrase and hands its text to onText. */
  const listen = (onText: (text: string) => void): void => {
    const run = async (): Promise<void> => {
      setListening(true);
      setHeard("");
      const outcome = await voice.listen(setHeard).finally(() => setListening(false));
      setHeard("");
      if (outcome.kind === "text") {
        onText(outcome.text);
        return;
      }
      if (outcome.kind === "needsConsent") {
        Alert.alert(t("voiceConsentTitle"), t("voiceConsentBody"), [
          { text: t("cancel"), style: "cancel" },
          {
            text: t("voiceConsentAgree"),
            onPress: () => {
              voice.giveConsent();
              void run();
            },
          },
        ]);
        return;
      }
      if (outcome.kind === "denied") {
        Alert.alert(t("voiceDenied"), undefined, [
          { text: t("cancel"), style: "cancel" },
          { text: t("openSettings"), onPress: () => void Linking.openSettings() },
        ]);
        return;
      }
      const key = MESSAGES[outcome.kind];
      if (key) Alert.alert(t(key));
    };
    void run();
  };

  return { listen, listening, heard, stop: () => voice.stop(), cancel: () => voice.cancel() };
}
