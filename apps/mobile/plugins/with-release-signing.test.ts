import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { patchBuildGradle } = require("./with-release-signing.js") as {
  patchBuildGradle: (source: string) => string;
};

/** The relevant part of the app/build.gradle that `expo prebuild` writes. */
const GENERATED = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

describe("with-release-signing", () => {
  const out = patchBuildGradle(GENERATED);

  it("adds a release key read from the environment, and keeps the debug key without one", () => {
    expect(out).toContain('System.getenv("CALMNOTE_KEYSTORE_PATH")');
    expect(out).toContain(
      'signingConfig System.getenv("CALMNOTE_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug',
    );
    // the debug build still uses the debug key
    expect(out).toMatch(/debug \{\n\s+signingConfig signingConfigs\.debug/);
  });

  it("stops a build that has a keystore but no password or alias", () => {
    expect(out).toContain("GradleException");
  });

  it("holds no secret and changes nothing the second time", () => {
    expect(out).not.toMatch(/storePassword '(?!android)/);
    expect(patchBuildGradle(out)).toBe(out);
  });

  it("fails loudly when the generated file looks different", () => {
    expect(() => patchBuildGradle("android {}")).toThrow(/does not look as expected/);
  });

  it("matches the real generated file when there is one", () => {
    let real: string;
    try {
      real = readFileSync(new URL("../android/app/build.gradle", import.meta.url), "utf8");
    } catch {
      return; // the android folder is generated and not in a fresh checkout
    }
    expect(() => patchBuildGradle(real)).not.toThrow();
  });
});
