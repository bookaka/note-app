/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
/**
 * Android app shortcuts: press and hold the app's icon and "New task" and "New note" appear, each a
 * link into the app (notespike://quick-add and notespike://new-note, handled by the routes of the
 * same name). They are plain static shortcuts, so no library and nothing running in the background.
 * Labels hold both languages, like the widget's.
 */
const fs = require("node:fs");
const path = require("node:path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const SHORTCUTS = [
  { id: "new_task", label: "Việc mới / New task", link: "notespike://quick-add" },
  { id: "new_note", label: "Ghi chú mới / New note", link: "notespike://new-note" },
];

/** res/xml/shortcuts.xml for the package. */
function shortcutsXml(pkg) {
  const items = SHORTCUTS.map(
    (s) => `  <shortcut
    android:shortcutId="${s.id}"
    android:enabled="true"
    android:shortcutShortLabel="@string/shortcut_${s.id}"
    android:shortcutLongLabel="@string/shortcut_${s.id}">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="${s.link}"
      android:targetPackage="${pkg}"
      android:targetClass="${pkg}.MainActivity" />
  </shortcut>`,
  ).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>\n<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">\n${items}\n</shortcuts>\n`;
}

/** res/values/shortcut_strings.xml. */
function shortcutStrings() {
  const items = SHORTCUTS.map((s) => `  <string name="shortcut_${s.id}">${s.label}</string>`).join(
    "\n",
  );
  return `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${items}\n</resources>\n`;
}

/** Points the main activity at the shortcuts file. Running it twice changes nothing more. */
function addShortcutsMeta(manifest) {
  const activity = manifest.manifest.application?.[0]?.activity?.find(
    (a) => a.$["android:name"] === ".MainActivity",
  );
  if (!activity) throw new Error("with-app-shortcuts: no .MainActivity in the manifest");
  const meta = (activity["meta-data"] ??= []);
  if (!meta.some((m) => m.$["android:name"] === "android.app.shortcuts"))
    meta.push({
      $: { "android:name": "android.app.shortcuts", "android:resource": "@xml/shortcuts" },
    });
  return manifest;
}

function withAppShortcuts(config) {
  const withMeta = withAndroidManifest(config, (c) => {
    c.modResults = addShortcutsMeta(c.modResults);
    return c;
  });
  return withDangerousMod(withMeta, [
    "android",
    (c) => {
      const res = path.join(c.modRequest.platformProjectRoot, "app/src/main/res");
      fs.mkdirSync(path.join(res, "xml"), { recursive: true });
      fs.writeFileSync(
        path.join(res, "xml/shortcuts.xml"),
        shortcutsXml(c.android?.package ?? "dev.note.spike"),
      );
      fs.writeFileSync(path.join(res, "values/shortcut_strings.xml"), shortcutStrings());
      return c;
    },
  ]);
}

module.exports = withAppShortcuts;
module.exports.shortcutsXml = shortcutsXml;
module.exports.shortcutStrings = shortcutStrings;
module.exports.addShortcutsMeta = addShortcutsMeta;
