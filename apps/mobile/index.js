// App entry: the Android widget task must be registered before the app starts (P10); then the
// normal expo-router entry.
import { Platform } from "react-native";
import { registerWidgetTaskHandler } from "react-native-android-widget";
import { widgetTaskHandler } from "./src/widgets/widget-task";

if (Platform.OS === "android") registerWidgetTaskHandler(widgetTaskHandler);

import "expo-router/entry";
