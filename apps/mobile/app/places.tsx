/**
 * Places for reminders by location: stand at a place, name it and save it. The coordinates stay on
 * this phone (never sent to the server or to other devices). A task then reminds when the person
 * arrives at or leaves a place (the task's sheet).
 */
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text, TextInput } from "../src/ui/text";
import { errorKey } from "../src/errors";
import { currentPoint } from "../src/places/geofence";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import { MAX_PLACES, TooManyPlacesError } from "../src/store/places";
import { Icon } from "../src/ui/icon";
import { Card, Chip, Divider } from "../src/ui/kit";
import { usePalette } from "../src/ui/theme";
import { useToast } from "../src/ui/toast";

const RADIUS = [100, 200, 500];

export default function PlacesScreen() {
  const { t } = useT();
  const p = usePalette();
  const store = useStore();
  const toast = useToast();
  const places = useStoreQuery((s) => s.listPlaces());
  const [name, setName] = useState("");
  const [radius, setRadius] = useState(200);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const here = await currentPoint();
      if (!here) {
        Alert.alert(t("placeNoLocation"));
        return;
      }
      store.addPlace({ name, lat: here.lat, lng: here.lng, radius });
      setName("");
      toast({ message: t("placeSaved") });
    } catch (e) {
      Alert.alert(
        e instanceof TooManyPlacesError ? t("placesFull", { n: MAX_PLACES }) : t(errorKey(e)),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = (id: string, placeName: string) =>
    Alert.alert(t("placeDeleteConfirm", { name: placeName }), undefined, [
      { text: t("cancel"), style: "cancel" },
      { text: t("delete"), style: "destructive", onPress: () => store.deletePlace(id) },
    ]);

  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      <Text style={{ color: p.textMuted, fontSize: 13 }}>{t("placesPrivacy")}</Text>

      <Card>
        {places.length === 0 && (
          <Text style={{ padding: 16, color: p.textMuted }}>{t("placesEmpty")}</Text>
        )}
        {places.map((pl, i) => (
          <View key={pl.id}>
            {i > 0 && <Divider inset={14} />}
            <View style={styles.row}>
              <Icon name="map-pin" size={18} color={p.accent} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15.5, fontWeight: "600" }}>{pl.name}</Text>
                <Text style={{ fontSize: 12.5, color: p.textMuted }}>
                  {t("placeMeters", { n: pl.radius })}
                </Text>
              </View>
              <Pressable
                onPress={() => remove(pl.id, pl.name)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t("delete")}
              >
                <Icon name="trash-2" size={18} color={p.danger} />
              </Pressable>
            </View>
          </View>
        ))}
      </Card>

      <Text style={{ fontSize: 13, color: p.textMuted, paddingLeft: 4 }}>{t("placesAdd")}</Text>
      <TextInput
        style={[styles.input, { color: p.text, backgroundColor: p.fill }]}
        value={name}
        onChangeText={setName}
        placeholder={t("placesNameLabel")}
        placeholderTextColor={p.textFaint}
        maxLength={40}
        accessibilityLabel={t("placesNameLabel")}
      />
      <View style={styles.chips}>
        {RADIUS.map((r) => (
          <Chip
            key={r}
            label={t("placeMeters", { n: r })}
            selected={radius === r}
            onPress={() => setRadius(r)}
          />
        ))}
      </View>
      <Pressable
        onPress={() => void save()}
        disabled={busy || name.trim() === ""}
        accessibilityRole="button"
        style={[
          styles.primary,
          { backgroundColor: p.accent, opacity: busy || name.trim() === "" ? 0.35 : 1 },
        ]}
      >
        <Text style={{ fontSize: 16, fontWeight: "700", color: p.onAccent }}>
          {t("placesSaveHere")}
        </Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  input: { height: 46, borderRadius: 14, paddingHorizontal: 14, fontSize: 15 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  primary: { height: 50, borderRadius: 16, alignItems: "center", justifyContent: "center" },
});
