import { expect, test } from "@playwright/test";
import { open, quickAdd, settle, tick, titleIs } from "./helpers";

test.describe("A new person's first minutes", () => {
  test("the getting started card follows what was done, and can be hidden for good", async ({
    page,
  }) => {
    await open(page);
    const card = page.getByRole("region", { name: "Getting started" });
    await expect(card).toBeVisible();
    await expect(card).toContainText("0/4");
    await expect(card.getByText("Add your first task")).toBeVisible();

    await quickAdd(page, "First task");
    await expect(card).toContainText("1/4");
    await tick(page, "First task").click();
    await expect(card).toContainText("2/4");

    // the "write a note" step goes and makes one
    await card.getByRole("button", { name: /Write a note/ }).click();
    await expect(page.locator(".titleinput")).toBeVisible();
    await titleIs(page, "My first note"); // one left empty would not be kept
    await open(page);
    await expect(card).toContainText("3/4");

    // hiding it is remembered
    await card.getByRole("button", { name: "Hide the getting started card" }).click();
    await expect(card).toHaveCount(0);
    await settle(page);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Checklist" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Getting started" })).toHaveCount(0);
  });

  test("the empty Notes screen offers a first note", async ({ page }) => {
    await open(page, "notes");
    await expect(page.getByText("Your notes live here")).toBeVisible();
    await page.getByRole("button", { name: "Write your first note" }).click();
    await expect(page.locator(".titleinput")).toBeVisible();
  });
});
