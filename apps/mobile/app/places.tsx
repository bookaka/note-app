/**
 * Places for reminders by location: stand at a place, name it and save it. The coordinates stay on
 * this phone (never sent to the server or to other devices). A task then reminds when the person
 * arrives at or leaves a place (the task's sheet). A tap on a place renames it, changes its circle,
 * moves it to where the person stands, or shows it in the phone's own maps app. There is no map in
 * the app: its tiles would come from a map service, which would learn where the places are.
 */
import { useState } from "react";
import { Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MenuSheet } from "../src/components/menu-sheet";
import { NameDialog } from "../src/components/name-dialog";
import { Text, TextInput } from "../src/ui/text";
import { errorKey } from "../src/errors";
import { currentPoint } from "../src/places/geofence";
import { mapLink } from "../src/places/logic";
import { useStore, useStoreQuery, useT } from "../src/store/provider";
import { MAX_PLACES, TooManyPlacesError, type GeoPlace } from "../src/store/places";
import { Icon } from "../src/ui/icon";
import { Button, Card, Chip, Divider, Screen } from "../src/ui/kit";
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
  const [picked, setPicked] = useState<GeoPlace | null>(null);
  const [renaming, setRenaming] = useState<GeoPlace | null>(null);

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

  const showOnMap = (pl: GeoPlace) =>
    Linking.openURL(mapLink(pl, Platform.OS)).catch(() => Alert.alert(t("placeNoMapApp")));

  const moveHere = async (pl: GeoPlace) => {
    try {
      const here = await currentPoint();
      if (!here) {
        Alert.alert(t("placeNoLocation"));
        return;
      }
      store.updatePlace(pl.id, here);
      toast({
        message: t("placeMoved"),
        actionLabel: t("undo"),
        onAction: () => store.updatePlace(pl.id, { lat: pl.lat, lng: pl.lng }),
      });
    } catch (e) {
      Alert.alert(t(errorKey(e)));
    }
  };

  const remove = (id: string, placeName: string) =>
    Alert.alert(t("placeDeleteConfirm", { name: placeName }), undefined, [
      { text: t("cancel"), style: "cancel" },
      { text: t("delete"), style: "destructive", onPress: () => store.deletePlace(id) },
    ]);

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
        <Text style={{ color: p.textMuted, fontSize: 13 }}>{t("placesPrivacy")}</Text>

        <Card>
          {places.length === 0 && (
            <Text style={{ padding: 16, color: p.textMuted }}>{t("placesEmpty")}</Text>
          )}
          {places.map((pl, i) => (
            <View key={pl.id}>
              {i > 0 && <Divider inset={14} />}
              <Pressable
                style={styles.row}
                onPress={() => setPicked(pl)}
                accessibilityRole="button"
                accessibilityLabel={`${pl.name}, ${t("placeMeters", { n: pl.radius })}`}
              >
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
              </Pressable>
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
        <Button
          label={t("placesSaveHere")}
          icon="map-pin"
          disabled={busy || name.trim() === ""}
          onPress={() => void save()}
        />
      </ScrollView>
      <MenuSheet
        visible={picked !== null}
        title={picked?.name}
        onClose={() => setPicked(null)}
        actions={
          picked
            ? [
                { label: t("placeShowOnMap"), icon: "map", onPress: () => void showOnMap(picked) },
                { label: t("rename"), icon: "edit-2", onPress: () => setRenaming(picked) },
                {
                  label: t("placeMoveHere"),
                  icon: "crosshair",
                  onPress: () => void moveHere(picked),
                },
                ...RADIUS.filter((r) => r !== picked.radius).map((r) => ({
                  label: t("placeCircle", { n: r }),
                  icon: "circle" as const,
                  onPress: () => store.updatePlace(picked.id, { radius: r }),
                })),
                {
                  label: t("delete"),
                  destructive: true,
                  onPress: () => remove(picked.id, picked.name),
                },
              ]
            : []
        }
      />
      {renaming && (
        <NameDialog
          visible
          title={t("placeRenameTitle")}
          initial={renaming.name}
          placeholder={t("placesNameLabel")}
          onSubmit={(n) => store.updatePlace(renaming.id, { name: n })}
          onClose={() => setRenaming(null)}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  input: { height: 48, borderRadius: 16, paddingHorizontal: 16, fontSize: 15 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
