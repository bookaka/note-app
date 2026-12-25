import { expect, test, type Page } from "@playwright/test";
import { editor, newNote, open, quickAdd, settle, tick } from "./helpers";

// Friday 25 December 2026, 10:00 in the browser's time zone: next week is 28 December to 3 January
const FRIDAY = new Date("2026-12-25T10:00:00+07:00");

async function addOn(page: Page, title: string, day: string): Promise<void> {
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByPlaceholder("What needs doing?").fill(title);
  await sheet.locator('input[type="date"]').fill(day);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
}

test.describe("The card of tasks from earlier", () => {
  test("moves them all to a chosen day, with Undo", async ({ page }) => {
    await page.clock.setFixedTime(FRIDAY);
    await open(page);
    await addOn(page, "Fix the bike", "2026-12-23");
    const card = page.locator(".earlier");
    await card.getByRole("button", { name: "Pick a date" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Pick a date").fill("2026-12-20");
    await expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled(); // a day gone by
    await sheet.getByLabel("Pick a date").fill("2026-12-30");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(card).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card).toBeVisible();
  });

  test("folds away until tomorrow, and can be shown again", async ({ page }) => {
    await page.clock.setFixedTime(FRIDAY);
    await open(page);
    await addOn(page, "Fix the bike", "2026-12-23");
    await page.getByRole("button", { name: "Hide until tomorrow" }).click();
    await expect(page.locator(".earlier")).toHaveCount(0);
    await expect(tick(page, "Fix the bike")).toBeHidden();
    await page.getByRole("button", { name: "From earlier · 1 Show" }).click();
    await expect(page.locator(".earlier")).toBeVisible();
    await page.getByRole("button", { name: "Hide until tomorrow" }).click();
    await page.clock.setFixedTime(new Date(FRIDAY.getTime() + 24 * 3600_000));
    await settle(page);
    // on the new day the plan opens by itself first
    await expect(page).toHaveURL(/#\/plan$/, { timeout: 40_000 });
    await page.getByRole("link", { name: "Cancel" }).click();
    await expect(page.locator(".earlier")).toBeVisible();
  });
});

test.describe("Planning next week", () => {
  test("from the review: gives tasks a day, and Undo puts them back", async ({ page }) => {
    await page.clock.setFixedTime(FRIDAY);
    await open(page);
    await quickAdd(page, "Pay rent");
    await addOn(page, "Read a book", "");
    await open(page, "review");
    await page.getByRole("link", { name: "Plan next week" }).click();
    await expect(page.getByRole("heading", { name: "Plan next week" })).toBeVisible();
    const save = page.getByRole("button", { name: /^Save/ });
    await expect(save).toBeDisabled();
    const book = page.getByRole("group", { name: "Read a book" });
    await book.getByRole("button", { name: "Monday" }).click();
    await book.getByRole("button", { name: "Monday" }).click(); // taken back
    await expect(save).toBeDisabled();
    await book.getByRole("button", { name: "Monday" }).click();
    await page
      .getByRole("group", { name: "Pay rent" })
      .getByRole("button", { name: "Sunday" })
      .click();
    await save.click();
    await expect(page.getByText("Next week is planned: 2 tasks moved")).toBeVisible();
    await open(page, "plan-week");
    await expect(book.getByRole("button", { name: "Monday" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByText("Already next week · 2")).toBeVisible();
  });

  test("the review moves one task to a chosen day", async ({ page }) => {
    await page.clock.setFixedTime(FRIDAY);
    await open(page);
    await quickAdd(page, "Pay rent");
    await open(page, "review");
    await page.getByRole("button", { name: "Pick a date" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByLabel("Pick a date").fill("2026-12-31");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Nothing left open. Nicely done.")).toBeVisible();
  });
});

test.describe("On a small phone", () => {
  test.use({ viewport: { width: 360, height: 760 } });
  test("the titles in the review and the week plan keep their room", async ({ page }) => {
    await page.clock.setFixedTime(FRIDAY);
    await open(page);
    await quickAdd(page, "Send the report");
    await open(page, "review");
    const title = page.locator(".review-open .name");
    expect((await title.boundingBox())!.width).toBeGreaterThan(200);
    await open(page, "plan-week");
    expect((await page.locator(".week-row .grow").boundingBox())!.width).toBeGreaterThan(200);
    const days = page.locator(".week-days .chip");
    const tops = await days.evaluateAll((all) => all.map((d) => d.getBoundingClientRect().top));
    expect(new Set(tops).size).toBe(1); // the seven days are on one line
  });
});

test.describe("Ordering the day", () => {
  test("a row can be dragged above another", async ({ page }) => {
    await open(page);
    for (const title of ["First", "Second", "Third"]) await quickAdd(page, title);
    await open(page, "plan");
    await page.getByRole("button", { name: "Next · 3 picked" }).click();
    const rows = page.locator(".plan-order li");
    await expect(rows.locator(".name")).toHaveText(["First", "Second", "Third"]);
    await rows.nth(2).dragTo(rows.nth(0), { targetPosition: { x: 60, y: 4 } });
    await expect(rows.locator(".name")).toHaveText(["Third", "First", "Second"]);
  });
});

test.describe("A note opened from its task", () => {
  test("shows the item, also far down the note", async ({ page }) => {
    await newNote(page, "Long list");
    await editor(page).locator(".ProseMirror").click();
    // a checklist far longer than the screen
    await page.keyboard.type("[ ] ");
    for (let i = 1; i <= 40; i++) {
      await page.keyboard.type(`Item ${i}`);
      if (i < 40) await page.keyboard.press("Enter");
    }
    const items = editor(page).locator('li[data-type="taskItem"], ul[data-type="taskList"] > li');
    await expect(items).toHaveCount(40);
    // the address a task made from the item links to: the item's stable id in the shared document
    const frame = page.frames().find((f) => f !== page.mainFrame())!;
    const key = await frame.evaluate(() => {
      type Item = { _item: { id: { client: number; clock: number } } | null };
      type Node = { type?: { name: string }; textContent?: string };
      type Plugin = {
        key: string;
        getState(s: unknown): { binding: { mapping: Map<Item, Node> } };
      };
      const { state } = (window as unknown as { __editor: { state: { plugins: Plugin[] } } })
        .__editor;
      const sync = state.plugins.find((p) => p.key.startsWith("y-sync"))!;
      for (const [type, node] of sync.getState(state).binding.mapping)
        if (node.type?.name === "taskItem" && node.textContent === "Item 20" && type._item)
          return `${type._item.id.client}:${type._item.id.clock}`;
      return "";
    });
    expect(key).toMatch(/^\d+:\d+$/);
    await settle(page);
    const note = new URL(page.url()).hash.slice(2);
    await open(page);
    await page.goto(`/#/${note}/${key}`);
    await expect(items).toHaveCount(40);
    await expect(items.nth(19)).toBeInViewport();
    await expect(items.nth(0)).not.toBeInViewport();
    await expect(items.nth(39)).not.toBeInViewport();
  });
});

test.describe("The clock beside a checklist item", () => {
  test("makes a task for the item, then opens that same task", async ({ page }) => {
    await newNote(page, "Groceries");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("[ ] Buy milk");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Buy eggs");
    const items = editor(page).locator('li[data-type="taskItem"], ul[data-type="taskList"] > li');
    await expect(items).toHaveCount(2);
    const milk = items.nth(0);
    const sheet = page.getByRole("dialog");
    await milk.locator(".task-chip, .task-line").click();
    await expect(sheet.getByPlaceholder("What needs doing?")).toHaveValue("Buy milk");
    await sheet.locator('input[type="time"]').first().fill("09:30");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toHaveCount(0);
    // the item shows its time, the other one does not
    await expect(milk).toContainText("9:30");
    await expect(items.nth(1)).not.toContainText("9:30");

    await milk.locator(".task-chip, .task-line").click();
    await expect(sheet.locator('input[type="time"]').first()).toHaveValue("09:30");
    await sheet.locator('input[type="time"]').first().fill("10:15");
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(milk).toContainText("10:15");

    // one task, linked to the item: ticking it on the Checklist ticks the item
    await settle(page);
    const note = new URL(page.url()).hash.slice(2);
    await open(page);
    await expect(tick(page, "Buy milk")).toHaveCount(1);
    await tick(page, "Buy milk").click();
    await settle(page);
    await open(page, note);
    await expect(milk).toHaveAttribute("data-checked", "true");
    await expect(items.nth(1)).toHaveAttribute("data-checked", "false");
  });
});
