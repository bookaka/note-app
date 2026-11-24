/**
 * AI for screens (P8): checks that AI is on, asks for consent once (the notice says what is sent
 * where), then runs the request, and turns every failure into a clear message (offline, off, cap).
 */
import { useMemo } from "react";
import { Alert } from "react-native";
import { errorKey } from "../errors";
import type { MessageKey } from "../i18n";
import { useT } from "../store/provider";
import { AiClient, type AiAnswer } from "./ai";
import { ApiError, NetworkError } from "./api";
import { useSession } from "./provider";

export function useAi() {
  const { api, state } = useSession();
  const { t } = useT();
  const client = useMemo(() => new AiClient(api), [api]);

  const explain = (e: unknown): MessageKey => {
    if (e instanceof NetworkError) return "aiNeedsNetwork";
    if (e instanceof ApiError) {
      if (e.code === "ai_disabled") return "aiDisabled";
      if (e.code === "ai_cap_reached") return "aiCapReached";
      if (e.code === "ai_unavailable") return "aiUnavailable";
      if (e.status === 404) return "aiNoReadableNotes";
    }
    return errorKey(e);
  };

  /** Runs work once AI is on and the user has agreed; null when it did not run (told why). */
  const run = async (work: () => Promise<AiAnswer>): Promise<AiAnswer | null> => {
    if (state !== "signed_in") {
      Alert.alert(t("aiSignIn"));
      return null;
    }
    try {
      const st = await client.status();
      if (!st.enabled) {
        Alert.alert(t("aiDisabled"));
        return null;
      }
      if (!st.consented) {
        const agreed = await new Promise<boolean>((resolve) =>
          Alert.alert(t("aiConsentTitle"), t("aiConsentBody"), [
            { text: t("cancel"), style: "cancel", onPress: () => resolve(false) },
            { text: t("aiConsentAgree"), onPress: () => resolve(true) },
          ]),
        );
        if (!agreed) return null;
        await client.consent(st.consent_version);
      }
      return await work();
    } catch (e) {
      Alert.alert(t(explain(e)));
      return null;
    }
  };

  return { client, run };
}
