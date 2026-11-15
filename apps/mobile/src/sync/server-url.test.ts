import { describe, expect, it } from "vitest";
import { DEV_DEFAULT_SERVER, chooseServerUrl } from "./server-url";

describe("chooseServerUrl", () => {
  it("release builds use the built-in address; development builds the setting, else the PC", () => {
    expect(chooseServerUrl(false, "http://10.0.2.2:9000", "https://notes.example.com")).toBe(
      "https://notes.example.com",
    );
    expect(chooseServerUrl(true, null, "https://notes.example.com")).toBe(DEV_DEFAULT_SERVER);
    expect(chooseServerUrl(true, "http://127.0.0.1:8090", "https://notes.example.com")).toBe(
      "http://127.0.0.1:8090",
    );
  });
});
