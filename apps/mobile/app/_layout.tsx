import { Stack } from "expo-router";
import { useEffect } from "react";
import { Appearance, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { SyncBanner } from "../src/components/sync-banner";
import { DeviceExtras } from "../src/device-extras";
import { useT } from "../src/store/provider";
import { StoreProvider } from "../src/store/provider";
import { SyncProvider } from "../src/sync/provider";
import { ToastProvider } from "../src/ui/toast";
import { ThemeProvider, usePalette, useThemeSetting } from "../src/ui/theme";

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
    headerTitleStyle: { fontWeight: "600" as const },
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
      <Stack.Screen name="trash" options={{ ...header, title: t("trash") }} />
      <Stack.Screen name="notices" options={{ ...header, title: t("notices") }} />
      <Stack.Screen
        name="sign-in"
        options={{ presentation: "modal", contentStyle: { backgroundColor: p.bg } }}
      />
      <Stack.Screen name="settings" options={sheet} />
      <Stack.Screen name="folders" options={sheet} />
      <Stack.Screen name="connections" options={sheet} />
      <Stack.Screen name="quick-add" options={sheet} />
      <Stack.Screen name="task/[id]" options={sheet} />
    </Stack>
  );
}

/** The screens, with the sync banner above them (it pushes them down while it is shown). */
function Shell() {
  const p = usePalette();
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <SyncBanner />
      <Screens />
    </View>
  );
}

export default function RootLayout() {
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
