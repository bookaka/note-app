import { Stack } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StoreProvider } from "../src/store/provider";
import { SyncProvider } from "../src/sync/provider";

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <StoreProvider>
        <SyncProvider>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="(main)" />
            <Stack.Screen name="note/[id]" options={{ headerShown: true }} />
            <Stack.Screen name="sign-in" options={{ presentation: "modal" }} />
          </Stack>
        </SyncProvider>
      </StoreProvider>
    </GestureHandlerRootView>
  );
}
