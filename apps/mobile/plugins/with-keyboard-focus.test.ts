import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { patchMainApplication, patchMainActivity } = require("./with-keyboard-focus.js") as {
  patchMainApplication: (source: string) => string;
  patchMainActivity: (source: string) => string;
};

/** The relevant part of the MainApplication.kt that `expo prebuild` writes. */
const GENERATED = `package me.calmnote.app

import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher

class MainApplication : Application(), ReactApplication {
  override fun onCreate() {
    super.onCreate()
    DefaultNewArchitectureEntryPoint.releaseLevel = ReleaseLevel.STABLE
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}
`;

const ACTIVITY = `package me.calmnote.app

import android.os.Build
import android.os.Bundle

class MainActivity : ReactActivity() {
  override fun getMainComponentName(): String = "main"

  override fun invokeDefaultOnBackPressed() {
  }
}
`;

describe("with-keyboard-focus", () => {
  it("turns the custom focus search off after React Native has loaded its defaults", () => {
    const out = patchMainApplication(GENERATED);
    expect(out).toContain("enableCustomFocusSearchOnClippedElementsAndroid(): Boolean = false");
    // After loadReactNative (which sets the defaults) and before anything else starts.
    expect(out.indexOf("loadReactNative(this)")).toBeLessThan(
      out.indexOf("ReactNativeFeatureFlags.override"),
    );
    expect(out.indexOf("ReactNativeFeatureFlags.override")).toBeLessThan(
      out.indexOf("ApplicationLifecycleDispatcher.onApplicationCreate"),
    );
    for (const name of ["ReactNativeFeatureFlags", "ReactNativeFeatureFlagsProvider"]) {
      expect(out).toContain(`import com.facebook.react.internal.featureflags.${name}\n`);
    }
  });

  it("changes nothing the second time", () => {
    const once = patchMainApplication(GENERATED);
    expect(patchMainApplication(once)).toBe(once);
  });

  it("fails loudly when the file has another shape, instead of skipping the fix", () => {
    expect(() => patchMainApplication("class MainApplication {}")).toThrow(
      /does not look as expected/,
    );
  });

  it("makes Esc act as Back, once", () => {
    const out = patchMainActivity(ACTIVITY);
    expect(out).toContain("import android.view.KeyEvent\n");
    expect(out).toContain("keyCode == KeyEvent.KEYCODE_ESCAPE");
    expect(out).toContain("onBackPressed()");
    // Tab must be able to reach the header's back button
    expect(out).toContain("keyCode == KeyEvent.KEYCODE_TAB");
    expect(out).toContain("touchscreenBlocksFocus = false");
    // the first screen's Back would background the app: Esc does not
    expect(out.indexOf("lastEscape < 1000")).toBeGreaterThan(
      out.indexOf("fun invokeDefaultOnBackPressed"),
    );
    expect(patchMainActivity(out)).toBe(out);
    expect(() => patchMainActivity("class MainActivity {}")).toThrow(/does not look as expected/);
  });
});
