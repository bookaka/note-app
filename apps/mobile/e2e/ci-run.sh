#!/usr/bin/env bash
# Runs on the emulator in CI: installs the development client, starts Metro, opens the app on it and
# runs the scenarios. The app is not signed in, so the scenario that needs sync is left out.
set -euo pipefail
cd "$(dirname "$0")/../../.."

APK=$(ls apps/mobile/android/app/build/outputs/apk/debug/*.apk | head -1)
adb install -r "$APK"
adb reverse tcp:8081 tcp:8081

(cd apps/mobile && CI=1 EXPO_NO_TELEMETRY=1 npx expo start --dev-client --port 8081 >"$OLDPWD/metro.log" 2>&1 &)
for _ in $(seq 1 60); do
  curl -sf http://127.0.0.1:8081/status >/dev/null && break
  sleep 2
done

# open the development client on Metro, and give the first bundle time to build
adb shell am start -a android.intent.action.VIEW \
  -d "calmnote://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081" me.calmnote.app
for _ in $(seq 1 90); do
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  ui=$(adb exec-out cat /sdcard/ui.xml 2>/dev/null || true)
  grep -q 'content-desc="Checklist"' <<<"$ui" && break
  sleep 5
done

E2E_SKIP=offline ADB=adb node apps/mobile/e2e/android.mjs
