/** Settings: the account, the language (phone, Vietnamese, English) and the app version. */
import Constants from "expo-constants";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AccountSection } from "../../src/components/account-section";
import { SyncWarningsSection } from "../../src/components/sync-warnings";
import { createLargeTestNote } from "../../src/dev-tools";
import type { LanguageSetting } from "../../src/store";
import { useStore, useStoreQuery, useT } from "../../src/store/provider";

export default function SettingsScreen() {
  const { t } = useT();
  const store = useStore();
  const setting = (useStoreQuery((s) => s.getSetting("language")) ?? "system") as LanguageSetting;
  const options: { value: LanguageSetting; label: string }[] = [
    { value: "system", label: t("languageSystem") },
    { value: "vi", label: t("languageVi") },
    { value: "en", label: t("languageEn") },
  ];
  return (
    <View style={styles.screen}>
      <AccountSection />
      <SyncWarningsSection />
      <Text style={styles.header}>{t("language")}</Text>
      {options.map((o) => (
        <Pressable
          key={o.value}
          style={styles.row}
          onPress={() => store.setSetting("language", o.value)}
          accessibilityRole="radio"
          accessibilityState={{ checked: setting === o.value }}
        >
          <Text style={styles.radio}>{setting === o.value ? "◉" : "○"}</Text>
          <Text>{o.label}</Text>
        </Pressable>
      ))}
      <Text style={styles.about}>
        {t("about", { version: Constants.expoConfig?.version ?? "0.0.0" })}
      </Text>
      {__DEV__ && (
        <Pressable style={styles.row} onPress={() => createLargeTestNote(store)}>
          <Text style={styles.dev}>{`DEV · 100k · FTS ${store.fts ? "on" : "off"}`}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingVertical: 8 },
  header: {
    fontSize: 12,
    fontWeight: "600",
    opacity: 0.6,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  radio: { fontSize: 18 },
  about: { opacity: 0.5, paddingHorizontal: 16, marginTop: 24 },
  dev: { opacity: 0.5 },
});
