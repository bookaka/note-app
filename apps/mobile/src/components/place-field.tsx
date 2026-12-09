/**
 * "Remind me at a place" in a task's sheet: pick one of the saved places and whether to remind on
 * arriving or on leaving. The first choice asks for location (with the app's own explanation);
 * places themselves are made in the Places screen.
 */
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import { useStoreQuery, useT } from "../store/provider";
import type { PlaceTrigger } from "../store";
import { ensureLocationForReminders } from "../places/access";
import { hasBackgroundLocation } from "../places/geofence";
import { Chip } from "../ui/kit";
import { usePalette } from "../ui/theme";

export interface PlaceChoice {
  placeId: string;
  trigger: PlaceTrigger;
}

export function PlaceField({
  value,
  onChange,
}: {
  value: PlaceChoice | null;
  onChange: (next: PlaceChoice | null) => void;
}) {
  const { t } = useT();
  const p = usePalette();
  const places = useStoreQuery((s) => s.listPlaces());
  const [busy, setBusy] = useState(false);

  const pick = async (placeId: string) => {
    if (value?.placeId === placeId) return onChange(null);
    if (!value && !(await hasBackgroundLocation())) {
      setBusy(true);
      const access = await ensureLocationForReminders(t).finally(() => setBusy(false));
      if (access === "denied") return;
    }
    onChange({ placeId, trigger: value?.trigger ?? "arrive" });
  };

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>{t("placeReminder")}</Text>
      <View style={styles.chips}>
        {places.map((pl) => (
          <Chip
            key={pl.id}
            label={pl.name}
            selected={value?.placeId === pl.id}
            onPress={() => !busy && void pick(pl.id)}
          />
        ))}
        <Chip label={t("placesManage")} onPress={() => router.push("/places")} />
      </View>
      {value && (
        <View style={styles.chips}>
          <Chip
            label={t("placeArrive")}
            selected={value.trigger === "arrive"}
            onPress={() => onChange({ ...value, trigger: "arrive" })}
          />
          <Chip
            label={t("placeLeave")}
            selected={value.trigger === "leave"}
            onPress={() => onChange({ ...value, trigger: "leave" })}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
