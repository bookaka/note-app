// App entry: the Android widget task must be registered before the app starts (P10); then the
// normal expo-router entry.
import { Platform } from "react-native";
import { registerWidgetTaskHandler } from "react-native-android-widget";
import { widgetTaskHandler } from "./src/widgets/widget-task";

if (Platform.OS === "android") registerWidgetTaskHandler(widgetTaskHandler);

// The place watcher must also exist when the system starts the app only to deliver a place event.
import "./src/places/geofence";
// So must the handler of a push that wakes the app without opening it.
import "./src/phone-push";

import "expo-router/entry";
