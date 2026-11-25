/**
 * Pull-to-refresh for the main lists: dragging down runs one sync pass and shows the spinner until
 * it is over. A failed pass is not an error here; the status line already reports it.
 */
import { useCallback, useState } from "react";
import { RefreshControl } from "react-native";
import { useSession } from "../sync/provider";
import { usePalette } from "./theme";

export function usePullRefresh() {
  const { syncNow } = useSession();
  const p = usePalette();
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    syncNow()
      .catch(() => undefined)
      .finally(() => setRefreshing(false));
  }, [syncNow]);
  return (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={p.accent}
      colors={[p.accent]}
      progressBackgroundColor={p.surface}
    />
  );
}
