/**
 * The main tabs (P14): Checklist, Calendar, Notes, Search. The screens are plain routes under a
 * Slot (the native tab container crashed the Android renderer), and the tab bar and the quick-add
 * bar float above them as glass.
 */
import { Slot } from "expo-router";
import { View } from "react-native";
import { FloatingBars } from "../../src/ui/tab-bar";
import { usePalette } from "../../src/ui/theme";

export default function MainLayout() {
  const p = usePalette();
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <Slot />
      <FloatingBars />
    </View>
  );
}
