import { describe, expect, it } from "vitest";
import { taskHistory } from "./history";

const task = (over: object) => ({
  day: "2026-11-30" as string | null,
  repeat: "daily" as const,
  doneDay: null,
  doneDays: [] as string[],
  ...over,
});
const WED = "2026-12-23";

describe("the history of a repeating task", () => {
  const states = (h: ReturnType<typeof taskHistory>) =>
    Object.fromEntries(h.weeks.flat().map((d) => [d.day, d.state]));

  it("shows five weeks, the current one last, with done and missed days", () => {
    const h = taskHistory(task({ doneDays: ["2026-10-01", "2026-12-20", "2026-12-22"] }), WED);
    expect(h.weeks).toHaveLength(5);
    expect(h.weeks[0]![0]!.day).toBe("2026-11-23");
    expect(h.weeks[4]![6]!.day).toBe("2026-12-27");
    const s = states(h);
    expect(s["2026-12-20"]).toBe("done");
    expect(s["2026-12-21"]).toBe("missed");
    expect(s["2026-12-22"]).toBe("done");
    expect(s["2026-12-23"]).toBe("today");
    expect(s["2026-12-24"]).toBe("off");
    expect(s["2026-11-29"]).toBe("off"); // before its first day
    expect([h.recent, h.total]).toEqual([2, 3]);
  });

  it("calls nothing missed before the first day it knows was done", () => {
    expect(Object.values(states(taskHistory(task({}), WED)))).not.toContain("missed");
    const s = states(taskHistory(task({ doneDays: ["2026-12-21"] }), WED));
    expect(s["2026-12-18"]).toBe("off");
    expect(s["2026-12-22"]).toBe("missed");
  });

  it("counts only the days the task is for", () => {
    const s = states(
      taskHistory(
        task({ repeat: "weekdays", doneDays: ["2026-12-18"], doneDay: "2026-12-18" }),
        WED,
      ),
    );
    expect(s["2026-12-19"]).toBe("off"); // a Saturday
    expect(s["2026-12-21"]).toBe("missed");
  });
});
