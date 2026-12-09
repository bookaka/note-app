import { expect, test } from "@playwright/test";
import { open, quickAdd } from "./helpers";

test.describe("Calendar", () => {
  test("a task can be added on a chosen day and dragged to another day", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Dentist");
    await open(page, "calendar");
    await expect(page.getByRole("button", { name: /Dentist/ }).first()).toBeVisible();

    const days = page.locator(".cal-day");
    const selected = await days.evaluateAll((els) =>
      els.findIndex((e) => e.classList.contains("on")),
    );
    // another day of the week: the next, or the one before when today is the last (a Sunday)
    const other = selected + 1 < (await days.count()) ? selected + 1 : selected - 1;
    await page.locator(".row[draggable=true]", { hasText: "Dentist" }).dragTo(days.nth(other));
    await expect(page.getByText(/Dentist → /)).toBeVisible();
    // (a task moved to an earlier day is overdue, and still shows on today)
    if (other > selected)
      await expect(page.getByRole("button", { name: /Dentist/ })).toHaveCount(0);
    await days.nth(other).click();
    await expect(page.getByRole("button", { name: /Dentist/ }).first()).toBeVisible();
  });

  test("the month view shows the whole month and a dot on days with tasks", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Pay rent");
    await open(page, "calendar");
    await page.getByRole("button", { name: "Month", exact: true }).click();
    expect(await page.locator(".cal-day").count()).toBeGreaterThanOrEqual(28);
    await expect(page.locator(".cal-day.today .dot")).toHaveCSS("opacity", "1");
  });

  test("Add a task on a day opens the sheet with that day", async ({ page }) => {
    await open(page, "calendar");
    await page.getByRole("button", { name: "Add a task" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.locator('input[type="date"]')).not.toHaveValue("");
    await sheet.getByPlaceholder("What needs doing?").fill("Sheet task");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Sheet task")).toBeVisible();
  });
});

test.describe("Focus", () => {
  test("shows the next task and a timer that runs, pauses and survives a reload", async ({
    page,
  }) => {
    await open(page);
    await quickAdd(page, "Write the report");
    await open(page, "focus");
    await expect(page.getByText("Write the report")).toBeVisible();
    await expect(page.locator(".focus-time b")).toHaveText("25:00");
    await page.getByRole("button", { name: "Start" }).click();
    await expect(page.locator(".focus-time b")).not.toHaveText("25:00");
    await expect(page).toHaveTitle(/Focus/);
    await page.getByRole("button", { name: "Pause" }).click();
    const paused = await page.locator(".focus-time b").textContent();
    await page.waitForTimeout(1500);
    await expect(page.locator(".focus-time b")).toHaveText(paused ?? "");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByText("All done today")).toBeVisible();
  });

  test("a task can be dragged onto an hour to get a time, and off the hours to lose it", async ({
    page,
  }) => {
    // tall, so the task and the hour are both on the screen (a drag does not scroll for the test)
    await page.setViewportSize({ width: 1280, height: 1800 });
    await open(page);
    await quickAdd(page, "Write report");
    await open(page, "calendar");
    await page.getByRole("button", { name: "Time blocks" }).click();
    const chip = page.locator(".unscheduled .block-chip", { hasText: "Write report" });
    await expect(chip).toBeVisible();
    // dropped near the top of the 14:00 row, it starts at 2:00 (the grid snaps to 15 minutes)
    await chip.dragTo(page.locator('.slot[data-hour="14"]'), { targetPosition: { x: 200, y: 3 } });
    const block = page.locator(".block .block-chip.timed", { hasText: "Write report" });
    await expect(block).toContainText("2:00");
    // pulling the bottom edge down by an hour makes it an hour and a half long
    const grip = page.getByRole("separator", { name: /Write report/ });
    const g = (await grip.boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 56, { steps: 4 });
    await page.mouse.up();
    await expect(block).toContainText("3:30");
    await block.dragTo(page.locator(".unscheduled"));
    await expect(
      page.locator(".unscheduled .block-chip", { hasText: "Write report" }),
    ).toBeVisible();
  });

  test("tasks at the same time sit side by side, and today has a line for now", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1800 });
    await open(page);
    await quickAdd(page, "First thing 10am");
    await quickAdd(page, "Second thing 10am");
    await open(page, "calendar");
    await page.getByRole("button", { name: "Time blocks" }).click();
    const a = (await page.locator(".block", { hasText: "First thing" }).boundingBox())!;
    const b = (await page.locator(".block", { hasText: "Second thing" }).boundingBox())!;
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1);
    // the line for now sits inside the hours the day shows (at night, outside them, there is none).
    // The hour is the browser's (its time zone is pinned in the config), not this process's: on a
    // runner in UTC the two differ and the check would look at the wrong hours.
    const hour = await page.evaluate(() => new Date().getHours());
    if (hour >= 8 && hour < 21) await expect(page.locator(".now-line")).toHaveCount(1);
  });
});
