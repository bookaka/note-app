/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
/**
 * Keeps the Tab key of a hardware keyboard moving through the whole screen on Android.
 *
 * React Native 0.88 turns on `enableCustomFocusSearchOnClippedElementsAndroid`. With it a
 * ScrollView drops Android's own answer when the next element is outside the list (the + button
 * and the tab bar are drawn after it) and asks Fabric instead, which wraps round inside the list:
 * on Notes, Tab went Folders, first card, Folders, first card and never reached the rest. The
 * flag cannot be changed from JavaScript, so this plugin sets it to false in MainApplication
 * after React Native has loaded its defaults and before anything reads a flag.
 */
const { withMainApplication } = require("expo/config-plugins");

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

function withKeyboardFocus(config) {
  return withMainApplication(config, (c) => {
    c.modResults.contents = patchMainApplication(c.modResults.contents);
    return c;
  });
}

module.exports = withKeyboardFocus;
module.exports.patchMainApplication = patchMainApplication;
