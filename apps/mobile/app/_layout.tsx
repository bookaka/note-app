import { Stack } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StoreProvider } from "../src/store/provider";
import { DeviceExtras } from "../src/device-extras";
import { SyncProvider } from "../src/sync/provider";

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <StoreProvider>
        <SyncProvider>
          <DeviceExtras />
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="(main)" />
            <Stack.Screen name="note/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="team/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="note/share/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="note/history/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="note/remind/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="note/comments/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="templates" options={{ headerShown: true }} />
            <Stack.Screen name="sign-in" options={{ presentation: "modal" }} />
          </Stack>
        </SyncProvider>
      </StoreProvider>
    </GestureHandlerRootView>
  );
}
