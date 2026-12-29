/**
 * Whether the note is saved and synced, as one small icon of a fixed size in the header: a tick
 * (synced), a spinner (sending), a cloud with a line through it (offline). The words stay for screen
 * readers. A short send does not flash the spinner: it shows only when sending lasts a moment, so
 * typing does not make the header blink.
 */
import { ActivityIndicator, View } from "react-native";
import type { MessageKey } from "../i18n";
import { useT } from "../store/provider";
import { Icon } from "../ui/icon";
import { usePalette } from "../ui/theme";
import { useSteady } from "../ui/use-steady";

const SIZE = 18;
const SPINNER_AFTER_MS = 700;

export function SaveStateIcon({ state }: { state: MessageKey | null }) {
  const { t } = useT();
  const p = usePalette();
  const shown = useSteady(state, (v) => v === "noteSending", SPINNER_AFTER_MS);
  if (shown === null) return null;
  return (
    <View
      style={{ width: SIZE + 4, height: SIZE + 4, alignItems: "center", justifyContent: "center" }}
      accessible
      accessibilityRole="text"
      accessibilityLabel={t(shown)}
      accessibilityLiveRegion="polite"
    >
      {shown === "noteSending" ? (
        <ActivityIndicator size="small" color={p.textMuted} />
      ) : shown === "noteSavedOffline" ? (
        <Icon name="cloud-off" size={SIZE} color={p.textMuted} />
      ) : (
        <Icon name="check" size={SIZE} color={p.success} />
      )}
    </View>
  );
}
