import { describe, expect, it } from "vitest";
import {
  buildReport,
  clearLog,
  MAX_ENTRIES,
  readLog,
  record,
  redact,
  type DiagStore,
} from "./diagnostics";

function memory(): DiagStore & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getSetting: (k) => raw.get(k) ?? null,
    setSetting: (k, v) => void raw.set(k, v),
  };
}

describe("the crash log", () => {
  it("keeps what happened, newest last, with the time", () => {
    const s = memory();
    record(s, "error", new TypeError("x is undefined"), 1000);
    record(s, "warn", "careful", 2000);
    const log = readLog(s);
    expect(log.map((e) => [e.kind, e.at])).toEqual([
      ["error", 1000],
      ["warn", 2000],
    ]);
    expect(log[0]!.message).toBe("TypeError: x is undefined");
    expect(log[0]!.stack).toBeDefined();
  });

  it("takes emails and tokens out, and cuts long messages", () => {
    expect(redact("failed for ada@example.com with Bearer abc.def-ghi")).toBe(
      "failed for <email> with Bearer <token>",
    );
    expect(redact("key " + "a".repeat(50))).toBe("key <token>");
    const s = memory();
    record(s, "error", new Error("x".repeat(2000)));
    expect(readLog(s)[0]!.message.length).toBeLessThanOrEqual(300);
  });

  it("keeps the last 20, and one line for an error that repeats", () => {
    const s = memory();
    for (let i = 0; i < 30; i++) record(s, "error", new Error(`failure ${i}`));
    expect(readLog(s)).toHaveLength(MAX_ENTRIES);
    expect(readLog(s).at(-1)!.message).toBe("Error: failure 29");
    const r = memory();
    for (let i = 0; i < 10; i++) record(r, "error", new Error("loop"), i);
    expect(readLog(r)).toHaveLength(1);
  });

  it("ignores browser notices that are not failures", () => {
    const s = memory();
    record(s, "error", "ResizeObserver loop completed with undelivered notifications.");
    expect(readLog(s)).toEqual([]);
  });

  it("survives a broken setting and a failing store", () => {
    const s = memory();
    s.raw.set("diagnostics", "{not json");
    expect(readLog(s)).toEqual([]);
    expect(() =>
      record(
        {
          getSetting: () => {
            throw new Error("db closed");
          },
          setSetting: () => undefined,
        },
        "error",
        new Error("x"),
      ),
    ).not.toThrow();
  });

  it("clears, and writes a report", () => {
    const s = memory();
    record(s, "error", new Error("boom"), Date.UTC(2026, 10, 26));
    const info = {
      app: "1.2.3",
      platform: "android",
      language: "vi",
      notes: 4,
      tasks: 9,
      sync: "synced",
    };
    const report = buildReport(info, readLog(s));
    expect(report).toContain("App 1.2.3 on android");
    expect(report).toContain("4 notes · 9 tasks · sync synced");
    expect(report).toContain("2026-11-26T00:00:00.000Z] error: Error: boom");
    clearLog(s);
    expect(buildReport(info, readLog(s))).toContain("No errors recorded.");
  });
});
