// The iOS home-screen widget (P10), built by @bacons/apple-targets at prebuild (macOS or EAS only).
// It shares the App Group with the app, which writes the to-do snapshot there.
/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "widget",
  name: "Todos",
  deploymentTarget: "17.0",
  colors: { $accent: "#3b6cff", $widgetBackground: "#ffffff" },
  entitlements: {
    "com.apple.security.application-groups":
      config.ios.entitlements["com.apple.security.application-groups"],
  },
});
