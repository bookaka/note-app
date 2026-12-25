import { describe, expect, it } from "vitest";
import {
  clock,
  FOCUS_KEPT_MS,
  focusReminder,
  type FocusSession,
  focusTaskOf,
  readSession,
  secondsLeft,
} from "./focus-timer";

describe("focus timer", () => {
  it("counts whole seconds up to the end and stops at 0", () => {
    expect(secondsLeft(10_000, 8_500)).toBe(2);
    expect(secondsLeft(10_000, 10_000)).toBe(0);
    expect(secondsLeft(10_000, 12_000)).toBe(0);
  });
  it("shows minutes and seconds", () => {
    expect(clock(1500)).toBe("25:00");
    expect(clock(247)).toBe("04:07");
    expect(clock(-3)).toBe("00:00");
    expect(clock(3600)).toBe("60:00");
  });
});

describe("the kept session", () => {
  const now = 1_800_000_000_000;
  const running: FocusSession = { taskId: "t1", minutes: 25, endsAt: now + 60_000, left: 1500 };

  it("comes back as it was, running or paused", () => {
    expect(readSession(JSON.stringify(running), now)).toEqual(running);
    const paused = { ...running, endsAt: null, left: 90 };
    expect(readSession(JSON.stringify(paused), now + 9e9)).toEqual(paused);
  });

  it("stays a while after its end, then is over", () => {
    const raw = JSON.stringify(running);
    expect(readSession(raw, running.endsAt! + FOCUS_KEPT_MS)).toEqual(running);
    expect(readSession(raw, running.endsAt! + FOCUS_KEPT_MS + 1)).toBeNull();
  });

  it("is nothing when missing or damaged", () => {
    for (const raw of [
      null,
      "",
      "{",
      "null",
      "1",
      '{"taskId":"t"}',
      '{"taskId":"","minutes":1,"left":1,"endsAt":null}',
    ])
      expect(readSession(raw, now)).toBeNull();
    expect(readSession(JSON.stringify({ taskId: "t", minutes: 25, left: 1 }), now)).toBeNull();
  });

  it("wants one notification at its end, and none while paused or once over", () => {
    const [entry] = focusReminder(running, "Time is up", "Write", now);
    expect(entry).toMatchObject({ at: running.endsAt, title: "Time is up", body: "Write" });
    expect(focusTaskOf(entry!.id)).toBe("t1");
    expect(focusReminder({ ...running, endsAt: null }, "", "", now)).toEqual([]);
    expect(focusReminder(running, "", "", running.endsAt!)).toEqual([]);
    expect(focusReminder(null, "", "", now)).toEqual([]);
  });

  it("knows its own notifications from the others", () => {
    expect(["task:t1:1", "review:2026-12-25:1260", undefined, "focus:"].map(focusTaskOf)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});
