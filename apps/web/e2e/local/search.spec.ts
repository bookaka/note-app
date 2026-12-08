import { expect, test } from "@playwright/test";
import { newNote, open, quickAdd, settle, tick, typeInNote } from "./helpers";

test.describe("Finding things", () => {
  test("the Search screen finds a note by a word in its text and a task by its name", async ({
    page,
  }) => {
    await newNote(page, "Groceries");
    await typeInNote(page, "oat milk and basil");
    await settle(page);
    await open(page);
    await quickAdd(page, "Water the basil");
    await open(page, "search");
    await page.getByRole("textbox").fill("basil");
    await expect(page.getByRole("link", { name: /Groceries/ })).toBeVisible();
    await expect(page.getByText("Water the basil")).toBeVisible();
  });

  test("operators narrow the search: tasks that are open or done, only tasks, pinned notes", async ({
    page,
  }) => {
    await open(page);
    await quickAdd(page, "Alpha chore");
    await quickAdd(page, "Beta chore");
    await tick(page, "Beta chore").click();
    await newNote(page, "Pinned thing");
    await page.getByRole("button", { name: "Pin to top" }).click();
    await settle(page);

    await open(page, "search");
    const box = page.getByRole("textbox");
    await box.fill("chore is:open");
    await expect(page.getByText("Alpha chore")).toBeVisible();
    await expect(page.getByText("Beta chore")).toHaveCount(0);
    await box.fill("chore is:done");
    await expect(page.getByText("Beta chore")).toBeVisible();
    await expect(page.getByText("Alpha chore")).toHaveCount(0);

    // an operator alone lists what it matches, and leaves out the other kind
    await box.fill("is:pinned");
    await expect(page.getByRole("link", { name: /Pinned thing/ })).toBeVisible();
    await expect(page.getByText("Alpha chore")).toHaveCount(0);
    await box.fill("is:task");
    await expect(page.getByText("Alpha chore")).toBeVisible();
    await expect(page.getByRole("link", { name: /Pinned thing/ })).toHaveCount(0);
  });

  test("a question about what to do is answered from the task list, offline", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Pay the bill today");
    await quickAdd(page, "Plan the trip tomorrow");
    await open(page, "search");
    const box = page.getByRole("textbox");
    await box.fill("what do I need to do today");
    const list = page.getByTestId("intent-tasks");
    await expect(list).toContainText("Pay the bill");
    await expect(list).not.toContainText("Plan the trip");
    // one word is a search for that word, not a question
    await box.fill("task");
    await expect(page.getByTestId("intent-tasks")).toHaveCount(0);
  });

  test("when nothing is found it offers to drop the filters, or to make what was looked for", async ({
    page,
  }) => {
    await open(page, "search");
    const box = page.getByRole("textbox");
    await box.fill("zebra is:pinned");
    await expect(page.getByText("Nothing found for “zebra”")).toBeVisible();
    await page.getByRole("button", { name: "Remove the filters" }).click();
    await expect(box).toHaveValue("zebra");

    await page.getByRole("button", { name: "Add a task “zebra”" }).click();
    await expect(page.getByRole("heading", { name: "Checklist" })).toBeVisible();
    await expect(tick(page, "zebra")).toBeVisible();

    await open(page, "search");
    await page.getByRole("textbox").fill("quokka");
    await page.getByRole("button", { name: "Create a note “quokka”" }).click();
    await expect(page.locator(".titleinput")).toHaveValue("quokka");
  });

  test("search ignores diacritics", async ({ page }) => {
    await newNote(page, "Họp nhóm");
    await typeInNote(page, "kế hoạch quý");
    await settle(page);
    await open(page, "search");
    await page.getByRole("textbox").fill("hop nhom");
    await expect(page.getByRole("link", { name: /Họp nhóm/ })).toBeVisible();
  });

  test("Ctrl+K opens the command palette: find a note, run a command", async ({ page }) => {
    await newNote(page, "Palette target");
    await open(page);
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await palette.getByRole("textbox").fill("palette tar");
    await expect(palette.getByRole("option", { name: /Palette target/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator(".titleinput")).toHaveValue("Palette target");

    await page.keyboard.press("Control+K");
    await page.getByRole("dialog", { name: "Command palette" }).getByRole("textbox").fill("dark");
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("keyboard shortcuts: g then k opens the calendar, t focuses the task line", async ({
    page,
  }) => {
    await open(page);
    await page.keyboard.press("g");
    await page.keyboard.press("k");
    await expect(page).toHaveURL(/#\/calendar/);
    await page.keyboard.press("g");
    await page.keyboard.press("c");
    await page.keyboard.press("t");
    await expect(page.getByRole("dialog").getByPlaceholder("What needs doing?")).toBeFocused();
  });
});
