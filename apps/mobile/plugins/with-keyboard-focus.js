/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
/**
 * Makes a hardware keyboard work on Android: Tab moves through the whole screen, Esc goes back.
 *
 * React Native 0.88 turns on `enableCustomFocusSearchOnClippedElementsAndroid`. With it a
 * ScrollView drops Android's own answer when the next element is outside the list (the + button
 * and the tab bar are drawn after it) and asks Fabric instead, which wraps round inside the list:
 * on Notes, Tab went Folders, first card, Folders, first card and never reached the rest. The
 * flag cannot be changed from JavaScript, so this plugin sets it to false in MainApplication
 * after React Native has loaded its defaults and before anything reads a flag.
 */
const { withMainApplication, withMainActivity } = require("expo/config-plugins");

const IMPORTS = [
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags",
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android",
  "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsProvider",
];

const OVERRIDE = `    // loadReactNative has already installed the stock flags, and they can only be set once:
    // drop them and install the same ones with the focus search turned off.
    ReactNativeFeatureFlags.dangerouslyReset()
    ReactNativeFeatureFlags.override(
      object : ReactNativeFeatureFlagsProvider by ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android() {
        override fun enableCustomFocusSearchOnClippedElementsAndroid(): Boolean = false
      }
    )
`;

const ANCHOR = "    loadReactNative(this)\n";
const IMPORT_ANCHOR = "import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint\n";

/** Pure text change, so it can be tested without Expo. Running it twice changes nothing more. */
function patchMainApplication(source) {
  if (source.includes("enableCustomFocusSearchOnClippedElementsAndroid")) return source;
  if (!source.includes(ANCHOR) || !source.includes(IMPORT_ANCHOR)) {
    throw new Error(
      "with-keyboard-focus: MainApplication.kt does not look as expected (no loadReactNative call). " +
        "Update plugins/with-keyboard-focus.js for this Expo version.",
    );
  }
  return source
    .replace(IMPORT_ANCHOR, IMPORT_ANCHOR + IMPORTS.map((l) => `${l}\n`).join(""))
    .replace(ANCHOR, ANCHOR + OVERRIDE);
}

const ACTIVITY_IMPORT = "import android.view.KeyEvent\n";
const ACTIVITY_IMPORT_ANCHOR = "import android.os.Bundle\n";
const ACTIVITY_ANCHOR = `  override fun getMainComponentName(): String = "main"\n`;
const BACK_ANCHOR = "  override fun invokeDefaultOnBackPressed() {\n";
const BACK_GUARD = `    // Esc must not send the app to the background from the first screen (Back does).
    if (android.os.SystemClock.uptimeMillis() - lastEscape < 1000) return
`;
const ESCAPE = `
  private var lastEscape = -10_000L

  /** Esc goes back, like the Back key: a hardware keyboard has no other way to leave a screen. */
  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (keyCode == KeyEvent.KEYCODE_ESCAPE && event.repeatCount == 0) {
      lastEscape = android.os.SystemClock.uptimeMillis()
      @Suppress("DEPRECATION") onBackPressed() // the same path as the Back key: React Native handles it there
      return true
    }
    return super.onKeyDown(keyCode, event)
  }
`;

/** Pure text change for MainActivity.kt: the Esc key acts as Back. Running it twice changes nothing more. */
function patchMainActivity(source) {
  if (source.includes("KEYCODE_ESCAPE")) return source;
  if (
    !source.includes(ACTIVITY_ANCHOR) ||
    !source.includes(ACTIVITY_IMPORT_ANCHOR) ||
    !source.includes(BACK_ANCHOR)
  ) {
    throw new Error(
      "with-keyboard-focus: MainActivity.kt does not look as expected (no getMainComponentName). " +
        "Update plugins/with-keyboard-focus.js for this Expo version.",
    );
  }
  return source
    .replace(ACTIVITY_IMPORT_ANCHOR, ACTIVITY_IMPORT_ANCHOR + ACTIVITY_IMPORT)
    .replace(ACTIVITY_ANCHOR, ACTIVITY_ANCHOR + ESCAPE)
    .replace(BACK_ANCHOR, BACK_ANCHOR + BACK_GUARD);
}

function withKeyboardFocus(config) {
  const app = withMainApplication(config, (c) => {
    c.modResults.contents = patchMainApplication(c.modResults.contents);
    return c;
  });
  return withMainActivity(app, (c) => {
    c.modResults.contents = patchMainActivity(c.modResults.contents);
    return c;
  });
}

module.exports = withKeyboardFocus;
module.exports.patchMainApplication = patchMainApplication;
module.exports.patchMainActivity = patchMainActivity;
