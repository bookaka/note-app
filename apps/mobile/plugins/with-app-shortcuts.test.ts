import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("./with-app-shortcuts");

describe("with-app-shortcuts", () => {
  it("makes a shortcut for a new task and a new note that link into the app", () => {
    const xml: string = plugin.shortcutsXml("dev.note.spike");
    expect(xml).toContain('android:data="notespike://quick-add"');
    expect(xml).toContain('android:data="notespike://new-note"');
    expect(xml).toContain('android:targetClass="dev.note.spike.MainActivity"');
    expect(plugin.shortcutStrings()).toContain("Việc mới / New task");
  });

  it("points the main activity at the file, once", () => {
    const manifest = {
      manifest: { application: [{ activity: [{ $: { "android:name": ".MainActivity" } }] }] },
    };
    plugin.addShortcutsMeta(manifest);
    plugin.addShortcutsMeta(manifest);
    const activity = manifest.manifest.application[0]!.activity[0] as unknown as {
      "meta-data": unknown[];
    };
    const meta = activity["meta-data"];
    expect(meta).toHaveLength(1);
  });

  it("refuses a manifest without the main activity", () => {
    expect(() =>
      plugin.addShortcutsMeta({ manifest: { application: [{ activity: [] }] } }),
    ).toThrow(/MainActivity/);
  });
});
