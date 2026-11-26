import { expect, test } from "@playwright/test";
import { newNote, open, quickAdd, settle, typeInNote } from "./helpers";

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
    await expect(page.locator("form.add input")).toBeFocused();
  });
});
