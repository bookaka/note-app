import { Drawer } from "expo-router/drawer";
import { FolderDrawer } from "../../src/components/folder-drawer";
import { useT } from "../../src/store/provider";

export default function MainLayout() {
  const { t } = useT();
  return (
    <Drawer drawerContent={(props) => <FolderDrawer {...props} />}>
      <Drawer.Screen name="index" options={{ title: t("appName") }} />
      <Drawer.Screen name="teams" options={{ title: t("teams") }} />
      <Drawer.Screen name="ask" options={{ title: t("askAi") }} />
      <Drawer.Screen name="trash" options={{ title: t("trash") }} />
      <Drawer.Screen name="settings" options={{ title: t("settings") }} />
      <Drawer.Screen name="notices" options={{ title: t("notices") }} />
    </Drawer>
  );
}
