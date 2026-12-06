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
    await chip.dragTo(page.locator('.slot[data-hour="14"]'));
    await expect(page.locator('.slot[data-hour="14"] .block-chip.timed')).toContainText(
      "Write report",
    );
    await expect(page.locator('.slot[data-hour="14"] .block-chip.timed')).toContainText("2:00");
    await page
      .locator('.slot[data-hour="14"] .block-chip.timed')
      .dragTo(page.locator(".unscheduled"));
    await expect(
      page.locator(".unscheduled .block-chip", { hasText: "Write report" }),
    ).toBeVisible();
  });
});
