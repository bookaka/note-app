import { describe, expect, it } from "vitest";
import type { ApiClient } from "./api";
import { clipReport, MAX_REPORT, sendReport } from "./diagnostics-send";

describe("sending a report", () => {
  it("keeps a short report whole and cuts a long one in the middle", () => {
    expect(clipReport("short")).toBe("short");
    const long = "HEAD" + "x".repeat(40_000) + "TAIL";
    const cut = clipReport(long);
    expect(cut.length).toBeLessThanOrEqual(MAX_REPORT + 10);
    expect(cut.startsWith("HEAD")).toBe(true);
    expect(cut.endsWith("TAIL")).toBe(true);
  });

  it("posts the app, the platform and the report", async () => {
    const calls: unknown[] = [];
    const api = {
      request: (method: string, path: string, o: unknown) => {
        calls.push([method, path, o]);
        return Promise.resolve();
      },
    } as unknown as ApiClient;
    await sendReport(api, { app: "1.0.0", platform: "web", report: "App 1.0.0" });
    expect(calls).toEqual([
      ["POST", "/v1/diagnostics", { body: { app: "1.0.0", platform: "web", report: "App 1.0.0" } }],
    ]);
  });
});
