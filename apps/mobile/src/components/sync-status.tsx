/** One line in the drawer: synced, syncing, offline (with how many changes wait), or why not. */
import { StyleSheet } from "react-native";
import { Text } from "../ui/text";
import { useT } from "../store/provider";
import { useSyncStatus } from "../sync/provider";
import { statusKey } from "../sync/status-text";
import { useSteady } from "../ui/use-steady";

export function SyncStatusLine() {
  const { t } = useT();
  const status = useSyncStatus();
  // a quick sync does not blink the line: "syncing" shows only when it lasts a moment
  const key = useSteady(statusKey(status.kind), (k) => k === "syncSyncing", 700);
  if (key === null) return null;
  const waiting = status.waiting > 0 ? ` · ${t("syncWaiting", { count: status.waiting })}` : "";
  return <Text style={styles.line} numberOfLines={1}>{`${t(key)}${waiting}`}</Text>;
}

const styles = StyleSheet.create({
  line: { paddingHorizontal: 16, paddingBottom: 8, opacity: 0.6, fontSize: 12 },
});
