import { Stack } from "expo-router";
import { useEffect } from "react";
import { getLocales } from "expo-localization";
import { useFonts } from "expo-font";
import { Appearance, Pressable, Text as RNText, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  SafeAreaInsetsContext,
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { SyncBanner, useSyncBanner } from "../src/components/sync-banner";
import { DeviceExtras } from "../src/device-extras";
import { resolveLanguage, translate } from "../src/i18n";
import { useT } from "../src/store/provider";
import { StoreProvider } from "../src/store/provider";
import { SyncProvider } from "../src/sync/provider";
import { FONT_FILES, familyFor } from "../src/ui/fonts";
import { ToastProvider } from "../src/ui/toast";
import { ThemeProvider, usePalette, useThemeSetting } from "../src/ui/theme";

/** A link that opens a screen of its own (quick-add, new-note) still has the main tabs below it. */
export const unstable_settings = { initialRouteName: "(main)" };

/** The screens. Plain screens get a native header in the app's colors; sheets are glass over a scrim. */
function Screens() {
  const p = usePalette();
  const { t } = useT();
  const setting = useThemeSetting();
  // Native parts (keyboard, pickers, the glass itself) follow the chosen theme too.
  useEffect(() => {
    Appearance.setColorScheme(setting === "system" ? "unspecified" : setting);
  }, [setting]);
  const header = {
    headerShown: true,
    headerStyle: { backgroundColor: p.bg },
    headerTintColor: p.text,
    headerTitleStyle: { fontFamily: familyFor("600") },
    headerShadowVisible: false,
    contentStyle: { backgroundColor: p.bg },
  };
  const sheet = {
    headerShown: false,
    presentation: "transparentModal" as const,
    animation: "slide_from_bottom" as const,
    contentStyle: { backgroundColor: "transparent" },
  };
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: p.bg } }}>
      <Stack.Screen name="(main)" />
      <Stack.Screen name="note/[id]" options={header} />
      <Stack.Screen name="team/[id]" options={header} />
      <Stack.Screen name="note/share/[id]" options={header} />
      <Stack.Screen name="note/history/[id]" options={header} />
      <Stack.Screen name="note/comments/[id]" options={header} />
      <Stack.Screen name="templates" options={{ ...header, title: t("fromTemplate") }} />
      <Stack.Screen name="teams" options={{ ...header, title: t("teams") }} />
      <Stack.Screen name="ask" options={{ ...header, title: t("askAi") }} />
      <Stack.Screen name="import" options={{ ...header, title: t("importTitle") }} />
      <Stack.Screen name="trash" options={{ ...header, title: t("trash") }} />
      <Stack.Screen name="places" options={{ ...header, title: t("placesTitle") }} />
      <Stack.Screen name="notices" options={{ ...header, title: t("notices") }} />
      <Stack.Screen
        name="sign-in"
        options={{ presentation: "modal", contentStyle: { backgroundColor: p.bg } }}
      />
      <Stack.Screen name="settings" options={sheet} />
      <Stack.Screen name="folders" options={sheet} />
      <Stack.Screen name="connections" options={sheet} />
      <Stack.Screen name="quick-add" options={sheet} />
      <Stack.Screen name="focus" options={{ headerShown: false }} />
      <Stack.Screen name="review" options={{ ...header, title: t("reviewTitle") }} />
      <Stack.Screen name="plan" options={{ ...header, title: t("planTitle") }} />
      <Stack.Screen name="plan-week" options={{ ...header, title: t("planWeek") }} />
      <Stack.Screen name="task/[id]" options={sheet} />
    </Stack>
  );
}

/** The screens, with the sync banner above them (it pushes them down while it is shown). */
function Shell() {
  const p = usePalette();
  const banner = useSyncBanner();
  const insets = useSafeAreaInsets();
  // the banner sits under the status bar, so the screens below it start at the top of their space
  const below = banner ? { ...insets, top: 0 } : insets;
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <SyncBanner banner={banner} />
      <SafeAreaInsetsContext.Provider value={below}>
        <Screens />
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

export default function RootLayout() {
  // the typeface files are bundled, so this is quick; the first frame waits for it
  const [fontsReady, fontError] = useFonts(FONT_FILES);
  if (!fontsReady && !fontError) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StoreProvider>
          <SyncProvider>
            <ThemeProvider>
              <ToastProvider>
                <DeviceExtras />
                <Shell />
              </ToastProvider>
            </ThemeProvider>
          </SyncProvider>
        </StoreProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * What the router shows when a screen fails while drawing: a way out instead of a white screen. It
 * sits outside the app's providers, so it uses nothing but the phone's language.
 */
export function ErrorBoundary({ retry }: { error: Error; retry: () => Promise<void> }) {
  const lang = resolveLanguage(
    null,
    getLocales().map((l) => l.languageTag),
  );
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 }}>
      <RNText style={{ fontSize: 20, fontWeight: "700" }}>{translate(lang, "crashTitle")}</RNText>
      <RNText style={{ textAlign: "center", lineHeight: 21 }}>
        {translate(lang, "crashText")}
      </RNText>
      <Pressable
        onPress={() => void retry()}
        accessibilityRole="button"
        style={{
          paddingHorizontal: 20,
          height: 44,
          borderRadius: 22,
          justifyContent: "center",
          backgroundColor: "#121016",
        }}
      >
        <RNText style={{ color: "#fff", fontWeight: "700" }}>
          {translate(lang, "crashReload")}
        </RNText>
      </Pressable>
    </View>
  );
}
