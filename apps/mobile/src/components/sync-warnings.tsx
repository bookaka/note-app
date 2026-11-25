/** Settings: the changes the server refused (the last 50), newest first. */
import { StyleSheet, View } from "react-native";
import { Text } from "../ui/text";
import { useStoreQuery, useT } from "../store/provider";
import { warningKey } from "../sync/status-text";

export function SyncWarningsSection() {
  const { t, date } = useT();
  const warnings = useStoreQuery((s) => s.syncWarnings());
  return (
    <View>
      <Text style={styles.header}>{t("syncWarnings")}</Text>
      {warnings.length === 0 && <Text style={styles.line}>{t("noSyncWarnings")}</Text>}
      {warnings.map((w) => (
        <Text key={w.id} style={styles.line}>
          {`${date(w.at)} · ${t(warningKey(w.code), { code: w.code })}`}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    fontSize: 12,
    fontWeight: "600",
    opacity: 0.6,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  line: { paddingHorizontal: 16, paddingVertical: 6 },
});
