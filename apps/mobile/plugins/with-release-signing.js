/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
/**
 * Signs the Android release with the person's own key instead of the debug key that `expo prebuild`
 * writes ("Caution! In production, you need to generate your own keystore file").
 *
 * The key never goes into the repository: Gradle reads where it is from the environment when it
 * builds. With CALMNOTE_KEYSTORE_PATH unset (a developer's build, CI) the release is signed with the
 * debug key as before, so nothing breaks; with it set the release uses
 *   CALMNOTE_KEYSTORE_PATH       the .jks / .keystore file
 *   CALMNOTE_KEYSTORE_PASSWORD   the store password
 *   CALMNOTE_KEY_ALIAS           the key's alias
 *   CALMNOTE_KEY_PASSWORD        the key's password (the store password when unset)
 * and the build stops if one that is needed is missing, rather than shipping a debug-signed app.
 */
const { withAppBuildGradle } = require("expo/config-plugins");

const RELEASE_SIGNING = `        release {
            def keystorePath = System.getenv("CALMNOTE_KEYSTORE_PATH")
            if (keystorePath) {
                def storePass = System.getenv("CALMNOTE_KEYSTORE_PASSWORD")
                def alias = System.getenv("CALMNOTE_KEY_ALIAS")
                if (!storePass || !alias) {
                    throw new GradleException("CALMNOTE_KEYSTORE_PATH is set, so CALMNOTE_KEYSTORE_PASSWORD and CALMNOTE_KEY_ALIAS are needed too")
                }
                storeFile file(keystorePath)
                storePassword storePass
                keyAlias alias
                keyPassword System.getenv("CALMNOTE_KEY_PASSWORD") ?: storePass
            }
        }
`;

/** Pure text change, so it can be tested without Expo. Running it twice changes nothing more. */
function patchBuildGradle(source) {
  if (source.includes("CALMNOTE_KEYSTORE_PATH")) return source;
  const signingAnchor = /signingConfigs \{\n {8}debug \{[\s\S]*?\n {8}\}\n/;
  const buildTypeAnchor =
    /(release \{\n(?: {12}\/\/[^\n]*\n)*) {12}signingConfig signingConfigs\.debug\n/;
  if (!signingAnchor.test(source) || !buildTypeAnchor.test(source)) {
    throw new Error(
      "with-release-signing: app/build.gradle does not look as expected (no signingConfigs.debug " +
        "or release signingConfig). Update plugins/with-release-signing.js for this Expo version.",
    );
  }
  return source
    .replace(signingAnchor, (m) => m + RELEASE_SIGNING)
    .replace(
      buildTypeAnchor,
      (_m, head) =>
        `${head}            signingConfig System.getenv("CALMNOTE_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug\n`,
    );
}

module.exports = (config) =>
  withAppBuildGradle(config, (c) => {
    c.modResults.contents = patchBuildGradle(c.modResults.contents);
    return c;
  });
module.exports.patchBuildGradle = patchBuildGradle;
