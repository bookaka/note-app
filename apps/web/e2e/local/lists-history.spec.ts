import { expect, test, type Page } from "@playwright/test";
import { editor, newNote, open, quickAdd, settle, tick } from "./helpers";

const titles = (page: Page) => page.locator("a.link-row .name").allTextContents();

test.describe("The order of the notes", () => {
  test("can be by name or by when they were made, and is remembered", async ({ page }) => {
    for (const title of ["Mận", "Ổi", "An"]) await newNote(page, title);
    await page.locator('nav.nav a[href="#/notes"]').click();
    const sort = page.getByLabel("Sort");
    await expect(sort).toHaveValue("updated");

    await sort.selectOption({ label: "Name A–Z" });
    await expect.poll(() => titles(page)).toEqual(["An", "Mận", "Ổi"]);
    await settle(page);
    await page.reload();
    await expect(sort).toHaveValue("title");
    await expect.poll(() => titles(page)).toEqual(["An", "Mận", "Ổi"]);

    // the oldest note edited last: first by change, last by when it was made
    await page.locator("a.link-row", { hasText: "Mận" }).click();
    await page.locator(".titleinput").fill("Mận chín");
    await page.waitForTimeout(900);
    await open(page, "notes");
    await sort.selectOption({ label: "Last changed" });
    await expect.poll(() => titles(page)).toEqual(["Mận chín", "An", "Ổi"]);
    await sort.selectOption({ label: "Newest" });
    await expect.poll(() => titles(page)).toEqual(["An", "Ổi", "Mận chín"]);
  });
});

test.describe("The boxes to pick a folder or a note", () => {
  const menu = async (page: Page, name: string) => {
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("dialog").getByRole("button", { name }).click();
    return page.getByRole("dialog", { name });
  };

  test("a folder is found by a part of its name, without the accents", async ({ page }) => {
    await open(page, "notes");
    for (const name of ["Công việc", "Du lịch Đà Nẵng"]) {
      await page.getByRole("button", { name: "New folder" }).click();
      await page.getByRole("dialog").getByRole("textbox").fill(name);
      await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    }
    await newNote(page, "Packing");
    const box = await menu(page, "Move to");
    await expect(box.getByRole("button", { name: "Top level" })).toBeVisible();
    await box.getByRole("searchbox").fill("da nang");
    await expect(box.getByRole("button", { name: "Công việc" })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(box).toHaveCount(0);
    await expect(page.locator(".crumbs")).toContainText("Du lịch Đà Nẵng");
  });

  test("a note is found by its name and linked, and no match is said", async ({ page }) => {
    await newNote(page, "Biên bản họp");
    await newNote(page, "From here");
    await editor(page).locator(".ProseMirror").click();
    const box = await menu(page, "Link to a note…");
    await box.getByRole("searchbox").fill("nothing like it");
    await expect(box.getByRole("status")).toHaveText("No name matches.");
    await box.getByRole("searchbox").fill("hop bien");
    await box.getByRole("button", { name: "Biên bản họp" }).click();
    await expect(editor(page).locator(".ProseMirror")).toContainText("[[Biên bản họp]]");
  });
});

test.describe("The history of a repeating task", () => {
  test.use({ timezoneId: "Asia/Ho_Chi_Minh" });

  test("keeps every completed day, in the calendar and in the task", async ({ page }) => {
    // a Wednesday, so yesterday and the day before are in the same week of the calendar
    await page.clock.install({ time: new Date("2026-12-23T03:00:00Z") });
    await open(page);
    await quickAdd(page, "Water the plants");
    await page.locator(".row-open", { hasText: "Water the plants" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByText("History")).toHaveCount(0); // it does not repeat yet
    await sheet.locator('input[type="date"]').fill("2026-12-14");
    await sheet.getByLabel("Repeat").selectOption("daily");
    await sheet.getByRole("button", { name: "Save" }).click();

    await open(page, "calendar");
    const day = (n: number) => page.locator(".cal-day", { hasText: new RegExp(`${n}$`) });
    for (const n of [21, 23]) {
      await day(n).click();
      await tick(page, "Water the plants").click();
      await expect(tick(page, "Water the plants", true)).toBeVisible();
    }
    // ticking the 23rd did not take the 21st away
    await day(21).click();
    await expect(tick(page, "Water the plants", true)).toBeVisible();
    await day(22).click();
    await expect(tick(page, "Water the plants")).toBeVisible();

    await page.locator(".row-open", { hasText: "Water the plants" }).click();
    const grid = sheet.getByRole("list", { name: "History" });
    await expect(grid.getByRole("listitem")).toHaveCount(3);
    await expect(grid.getByLabel(/21.*: done/)).toBeVisible();
    await expect(grid.getByLabel(/22.*: missed/)).toBeVisible();
    await expect(sheet.getByText("2 times in the last 5 weeks · 2 in all")).toBeVisible();
    await page.keyboard.press("Escape");

    await open(page, "review");
    await expect(page.getByText("1 of 1 done")).toBeVisible();
  });
});
