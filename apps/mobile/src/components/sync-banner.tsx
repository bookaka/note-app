/**
 * The sync banner: a small pill at the top of every screen that appears only when something needs
 * to be known (offline with its waiting changes, a sign-in that ended, an old app, or changes that
 * stay unsent). One tap does the useful thing: retry, sign in, or open settings.
 */
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useT } from "../store/provider";
import { bannerOf, PENDING_SHOWN_AFTER_MS, type Banner } from "../sync/banner";
import { useSession, useSyncStatus } from "../sync/provider";
import { Text } from "../ui/text";
import { usePalette } from "../ui/theme";

/** True once changes have been waiting for PENDING_SHOWN_AFTER_MS without a break. */
function usePendingLong(waiting: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (waiting === 0) {
      setLong(false);
      return;
    }
    const id = setTimeout(() => setLong(true), PENDING_SHOWN_AFTER_MS);
    return () => clearTimeout(id);
  }, [waiting > 0]);
  return long && waiting > 0;
}

/**
 * Being offline shows the banner only once it has lasted OFFLINE_SHOWN_AFTER_MS: the banner pushes
 * every screen down, so a connection that drops for a moment (or the first connect after opening
 * the app) must not make the whole screen jump. A sign-in that ended or an old app show at once.
 */
export const OFFLINE_SHOWN_AFTER_MS = 2_500;

function useSettled(banner: Banner | null): Banner | null {
  const wait = banner?.key === "syncBannerOffline" || banner?.key === "syncBannerOfflineCount";
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!wait) return;
    const id = setTimeout(() => setSettled(true), OFFLINE_SHOWN_AFTER_MS);
    return () => clearTimeout(id);
  }, [wait]);
  return wait && !settled ? null : banner;
}

/** What the banner says now, or null (the layout needs to know whether it is there). */
export function useSyncBanner(): Banner | null {
  const status = useSyncStatus();
  return useSettled(bannerOf(status, usePendingLong(status.waiting)));
}

export function SyncBanner({ banner }: { banner: Banner | null }) {
  const p = usePalette();
  const { t } = useT();
  const insets = useSafeAreaInsets();
  const { syncNow } = useSession();
  if (!banner) return null;
  const act = () => {
    if (banner.action === "retry") void syncNow();
    else if (banner.action === "sign-in") router.push("/sign-in");
    else router.push("/settings");
  };
  const warn = banner.tone === "warn";
  return (
    <Animated.View
      entering={FadeInUp.duration(180)}
      exiting={FadeOutUp.duration(160)}
      style={{ paddingTop: insets.top + 4, paddingHorizontal: 12, paddingBottom: 2 }}
    >
      <Pressable
        onPress={act}
        accessibilityRole="button"
        accessibilityLabel={`${t(banner.key, { count: banner.count })}. ${t(banner.actionKey)}`}
        style={[
          styles.pill,
          {
            backgroundColor: warn ? p.dangerSoft : p.surface,
            borderColor: warn ? p.danger : p.border,
          },
        ]}
      >
        <Text numberOfLines={1} style={[styles.text, { color: p.text }]}>
          {t(banner.key, { count: banner.count })}
        </Text>
        <Text style={[styles.action, { color: warn ? p.danger : p.accent }]}>
          {t(banner.actionKey)}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1, fontSize: 12.5 },
  action: { fontSize: 12.5, fontWeight: "700" },
});
