import { describe, expect, it } from "vitest";
import { translate } from "../i18n";
import { taskBadges } from "./badges";
import type { Task } from "./model";

const TODAY = "2026-12-25";
const t = ((key: never, vars: never) => translate("en", key, vars)) as Parameters<
  typeof taskBadges
>[0];
const task = (over: Partial<Task>): Task =>
  ({
    id: "a",
    itemKey: "1:2",
    day: TODAY,
    startMin: null,
    endMin: null,
    remindMin: null,
    repeat: "none",
    doneDay: null,
    ...over,
  }) as Task;
const badge = (over: Partial<Task>) => taskBadges(t, "en", [task(over)], TODAY)[0];

describe("the time beside a checklist item", () => {
  it("shows the time today, with the reminder", () => {
    expect(badge({ startMin: 570, remindMin: 0 })).toMatchObject({
      key: "1:2",
      label: expect.stringContaining("9:30"),
      remind: "At start",
      tone: "accent",
    });
  });
  it("names another day, and marks a day gone by unless it is done", () => {
    expect(badge({ day: "2026-12-26" })).toMatchObject({ label: "Tomorrow", tone: "accent" });
    expect(badge({ day: "2026-12-24" })).toMatchObject({ label: "Yesterday", tone: "danger" });
    expect(badge({ day: "2026-12-24", doneDay: TODAY })).toMatchObject({ tone: "done" });
  });
  it("shows nothing for a task without an item, or for today with no time", () => {
    expect(badge({ itemKey: null, startMin: 570 })).toBeUndefined();
    expect(badge({})).toBeUndefined();
  });
});
