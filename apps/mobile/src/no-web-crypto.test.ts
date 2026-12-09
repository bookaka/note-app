import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The phone's JavaScript engine (Hermes) has no `globalThis.crypto.randomUUID`: a screen that calls
 * it throws the moment it runs (the note's Image and file buttons did, and so did "new team").
 * Screens take their ids from expo-crypto instead.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx$/.test(name) ? [path] : [];
  });
}

describe("screens of the phone app", () => {
  it("do not call crypto.randomUUID, which the phone does not have", () => {
    const bad = files(join(__dirname, "..", "app")).filter((f) =>
      /\bcrypto\.randomUUID\(/.test(readFileSync(f, "utf8")),
    );
    expect(bad).toEqual([]);
  });
});
