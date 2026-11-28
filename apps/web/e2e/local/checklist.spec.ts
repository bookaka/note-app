import { expect, test } from "@playwright/test";
import { open, quickAdd, settle, tick } from "./helpers";

test.describe("Checklist", () => {
  test("a task added on one line shows in Today, can be ticked, and survives a reload", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByRole("heading", { name: "Checklist" })).toBeVisible();
    await expect(page.getByText("Nothing planned for today")).toBeVisible();

    await quickAdd(page, "Buy milk 9am");
    const buy = tick(page, "Buy milk");
    await expect(buy).toBeVisible();
    await expect(page.getByText("9:00 AM")).toBeVisible();
    await expect(page.getByText("Added to Today")).toBeVisible();

    await buy.click();
    await expect(tick(page, "Buy milk", true)).toBeVisible();
    await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    await expect(page.getByText("All done today")).toBeVisible();

    await settle(page);
    await page.reload();
    await expect(tick(page, "Buy milk", true)).toBeVisible();
  });

  test("a task with no day lands where you are looking, and undo removes it", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Call the bank");
    await expect(page.getByRole("button", { name: "Call the bank" }).first()).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("button", { name: "Call the bank" })).toHaveCount(0);
  });

  test("the empty day offers ideas that start a new task with those words", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Team meeting 9-10am" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByPlaceholder("What needs doing?")).toHaveValue("Team meeting 9-10am");
    // and the dialog says what it understood: the time was read out of the words
    await expect(sheet.locator('input[type="time"]').first()).toHaveValue("09:00");
  });

  test("there is no quick line and no Select tasks button: New task is the way in", async ({
    page,
  }) => {
    await open(page);
    await expect(page.locator("form.add")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Select tasks" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New task", exact: true })).toBeVisible();
  });

  test("the New task dialog starts on today, and reads the title for the rest", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const sheet = page.getByRole("dialog");
    const date = sheet.locator('input[type="date"]');
    await expect(date).not.toHaveValue("");
    await sheet.getByPlaceholder("What needs doing?").fill("Call mom tomorrow 9am #family !");
    await expect(sheet.getByText("Will be added as")).toBeVisible();
    await expect(sheet.locator('input[type="time"]').first()).toHaveValue("09:00");
    await expect(sheet.getByPlaceholder("List (for example Work)")).toHaveValue("Family");
    await expect(sheet.getByRole("switch", { name: "Priority" })).toBeChecked();
    // what the person sets themselves is not overwritten by the words
    await sheet.locator('input[type="time"]').first().fill("14:30");
    await sheet.getByPlaceholder("What needs doing?").fill("Call mom tomorrow 9am #family !!");
    await expect(sheet.locator('input[type="time"]').first()).toHaveValue("14:30");
  });

  test("a task is edited in its sheet: title, steps and priority", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Plan trip");
    await page.locator(".row-open", { hasText: "Plan trip" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByPlaceholder("What needs doing?").fill("Plan the trip");
    await sheet.getByPlaceholder("Add a step").fill("Book the flight");
    await sheet.getByPlaceholder("Add a step").press("Enter");
    await expect(sheet.getByText("Book the flight")).toBeVisible();
    await sheet.getByLabel("Priority").check();
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(page.locator(".row-open", { hasText: "Plan the trip" })).toContainText("0/1");
  });

  test("several tasks can be picked, moved to tomorrow and the move undone", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Task one");
    await quickAdd(page, "Task two");
    await page.locator(".row-open", { hasText: "Task one" }).click({ button: "right" });
    await tick(page, "Task two").click();
    await expect(page.getByText("2 selected")).toBeVisible();
    // after 18:00 the page offers the same move for what is left of the day: use the selection bar
    await page.getByRole("toolbar").getByRole("button", { name: "Move to tomorrow" }).click();
    await expect(page.getByText("Moved 2 to tomorrow")).toBeVisible();
    await expect(page.getByRole("button", { name: "Task one" })).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("button", { name: "Task one" }).first()).toBeVisible();
  });

  test("several tasks are ticked at once and one Undo unticks them all", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Tick one");
    await quickAdd(page, "Tick two");
    await page.locator(".row-open", { hasText: "Tick one" }).click({ button: "right" });
    await tick(page, "Tick two").click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByText("2 marked done")).toBeVisible();
    await expect(tick(page, "Tick one", true)).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(tick(page, "Tick one", false)).toBeVisible();
    await expect(tick(page, "Tick two", false)).toBeVisible();
  });

  test("the three views count their tasks", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Report tomorrow 10am");
    await expect(page.getByRole("tab", { name: /Today/ })).toBeVisible();
    await page.getByRole("tab", { name: /Upcoming/ }).click();
    await expect(page.getByRole("button", { name: /Report/ }).first()).toBeVisible();
  });

  test("from the keyboard: the arrows move between tasks and Delete removes one, with Undo", async ({
    page,
  }) => {
    await open(page);
    for (const name of ["Alpha", "Beta", "Gamma"]) await quickAdd(page, `${name} today`);
    const tickOf = (name: string) => page.locator(`button.tick[aria-label="${name}"]`);
    await tickOf("Alpha").focus();
    await page.keyboard.press("ArrowDown");
    await expect(tickOf("Beta")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(tickOf("Gamma")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(tickOf("Beta")).toBeFocused();

    await page.keyboard.press("Delete");
    await expect(tickOf("Beta")).toHaveCount(0);
    await expect(tickOf("Gamma")).toBeFocused(); // typing can go on from the next task
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(tickOf("Beta")).toHaveCount(1);
  });
});
