import { expect, test } from "@playwright/test";
import { editor, newNote, open, settle, titleIs, typeInNote } from "./helpers";

test.describe("Notes", () => {
  test("a note keeps its title and text, and shows them in the list after a reload", async ({
    page,
  }) => {
    await newNote(page, "Trip plan");
    await typeInNote(page, "Pack the green bag");
    await expect(editor(page).getByText("Pack the green bag")).toBeVisible();
    await settle(page);
    await page.reload();
    await open(page, "notes");
    const row = page.locator("a.link-row", { hasText: "Trip plan" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Pack the green bag");
  });

  test("folders hold notes and show a trail", async ({ page }) => {
    await open(page, "notes");
    await page.getByRole("button", { name: "New folder" }).click();
    await page.getByRole("dialog").getByRole("textbox").fill("Study");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await page.locator("a.link-row", { hasText: "Study" }).click();
    await expect(page.getByRole("heading", { name: "Study" })).toBeVisible();
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await titleIs(page, "Grammar");
    await page.locator('nav.nav a[href="#/notes"]').click();
    await page.locator("a.link-row", { hasText: "Study" }).click();
    await expect(page.locator("a.link-row", { hasText: "Grammar" })).toBeVisible();
    await expect(page.locator(".crumbs")).toContainText("Study");
  });

  test("a sub-page sits inside its parent and is hidden from the top level", async ({ page }) => {
    await newNote(page, "Parent page");
    await page.getByRole("button", { name: "Add a sub-page" }).click();
    await titleIs(page, "Child page");
    await expect(page.locator(".crumbs")).toContainText("Parent page");
    await open(page, "notes");
    await expect(page.locator("a.link-row", { hasText: "Parent page" })).toContainText("1");
    await expect(page.locator("a.link-row", { hasText: "Child page" })).toHaveCount(0);
    await page.locator("a.link-row", { hasText: "Parent page" }).click();
    await expect(page.locator(".chip", { hasText: "Child page" })).toBeVisible();
  });

  test("deleting a note takes its sub-pages to the trash with it, and restoring brings them back", async ({
    page,
  }) => {
    await newNote(page, "Parent to delete");
    await page.getByRole("button", { name: "Add a sub-page" }).click();
    await titleIs(page, "Child to delete");
    await page.getByRole("link", { name: "Parent to delete" }).first().click();
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await open(page, "notes");
    // neither is left on the Notes screen, not even the child at the top level
    await expect(page.locator("a.link-row", { hasText: "Child to delete" })).toHaveCount(0);
    await expect(page.locator("a.link-row", { hasText: "Parent to delete" })).toHaveCount(0);

    // the trash shows one item: the parent
    await open(page, "trash");
    await expect(page.getByText("Parent to delete")).toBeVisible();
    await expect(page.getByText("Child to delete")).toHaveCount(0);
    await page.getByRole("button", { name: "Restore" }).click();
    await open(page, "notes");
    await page.locator("a.link-row", { hasText: "Parent to delete" }).click();
    await expect(page.locator(".chip", { hasText: "Child to delete" })).toBeVisible();
  });

  test("making a sub-page top level can be undone", async ({ page }) => {
    await newNote(page, "Keeps its child");
    await page.getByRole("button", { name: "Add a sub-page" }).click();
    await titleIs(page, "Wandering child");
    await expect(page.locator(".crumbs")).toContainText("Keeps its child");
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Make a top-level page" }).click();
    await expect(page.getByText("Note moved")).toBeVisible();
    // a top-level page still shows where it is (just "Notes"), but no parent
    await expect(page.locator(".crumbs li")).toHaveCount(1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".crumbs")).toContainText("Keeps its child");
  });

  test("[[a link]] to another note lists it under Mentioned in", async ({ page }) => {
    await newNote(page, "Alpha");
    await open(page, "notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await titleIs(page, "Beta");
    await typeInNote(page, "See [[Alpha]] now");
    await page.locator(".strip-btn", { hasText: "Links 1" }).click();
    await expect(page.locator(".links-box .chip", { hasText: "Alpha" })).toBeVisible();
    await settle(page);
    await open(page, "notes");
    await page
      .locator("a.link-row", { has: page.locator(".name", { hasText: /^Alpha$/ }) })
      .click();
    await page.locator(".strip-btn", { hasText: "Mentions 1" }).click();
    await expect(page.locator(".links-box")).toContainText("Mentioned in");
    await expect(page.locator(".links-box")).toContainText("Beta");
  });

  test("a [[link]] shows as its title and a click opens that note, a sub-page too", async ({
    page,
  }) => {
    await newNote(page, "Gamma");
    await page.getByRole("button", { name: "Add a sub-page" }).click();
    await titleIs(page, "Gamma child");
    await settle(page);
    await open(page, "notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await titleIs(page, "Delta");
    await typeInNote(page, "Go to [[gamma CHILD]] or [[Nowhere yet]]");
    const link = editor(page).locator(".note-link:not(.note-link-mark)", {
      hasText: "gamma CHILD",
    });
    await expect(link).toBeVisible();
    await expect(
      editor(page).locator(".note-link.missing", { hasText: "Nowhere yet" }).first(),
    ).toBeVisible();
    await editor(page)
      .locator("h1, h2, p")
      .first()
      .click({ position: { x: 2, y: 2 } });
    await link.click();
    await expect(page.locator(".titleinput")).toHaveValue("Gamma child");
    await expect(page.locator(".slash-menu")).toHaveCount(0);
  });

  test("a note is pinned, tinted, deleted and brought back from the trash", async ({ page }) => {
    await newNote(page, "Keep me");
    await page.getByRole("button", { name: "Pin to top" }).click();
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Colour and icon" }).click();
    await page.getByRole("radio", { name: "teal" }).click();
    await page.getByRole("radio", { name: "📚" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.locator(".title-icon")).toHaveText("📚");

    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.locator("a", { hasText: "Keep me" })).toHaveCount(0);

    await open(page, "trash");
    await expect(page.getByText("Keep me")).toBeVisible();
    await page.getByRole("button", { name: "Restore" }).click();
    await open(page, "notes");
    await expect(page.getByRole("link", { name: /Keep me/ })).toBeVisible();
  });

  test("several notes are selected and deleted together, and one Undo brings them all back", async ({
    page,
  }) => {
    await newNote(page, "Del A");
    await newNote(page, "Del B");
    await newNote(page, "Stay C");
    await settle(page);
    await open(page, "notes");
    // a right-click starts the selection; there is no Select button
    await expect(page.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: /Del A/ }).click({ button: "right" });
    await page.getByRole("checkbox", { name: "Del B" }).click();
    await expect(page.getByText("2 selected")).toBeVisible();
    await page.getByRole("button", { name: "Delete selected" }).click();
    await expect(page.getByText("2 notes moved to the trash")).toBeVisible();
    await expect(page.getByRole("link", { name: /Del A/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Stay C/ })).toBeVisible();

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("link", { name: /Del A/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /Del B/ })).toBeVisible();
  });

  test("what was ticked in one list is not carried into another", async ({ page }) => {
    await newNote(page, "Carry A");
    await settle(page);
    await open(page, "notes");
    await page.getByRole("link", { name: /Carry A/ }).click({ button: "right" });
    await expect(page.getByText("1 selected")).toBeVisible();
    await page.goto("/#/tag/nothing");
    await page.goto("/#/notes");
    await expect(page.getByRole("button", { name: "New note", exact: true })).toBeVisible();
    await expect(page.getByText("1 selected")).toHaveCount(0);
  });

  test("Ctrl-click and Space also pick a note, and Esc puts the picking away", async ({ page }) => {
    await newNote(page, "Pick A");
    await newNote(page, "Pick B");
    await settle(page);
    await open(page, "notes");
    await page.getByRole("link", { name: /Pick A/ }).click({ modifiers: ["Control"] });
    await expect(page.getByText("1 selected")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("1 selected")).toHaveCount(0);
    await page.getByRole("link", { name: /Pick B/ }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByText("1 selected")).toBeVisible();
    await expect(page).toHaveURL(/#\/notes$/); // picking did not open the note
  });

  test("deleting one note offers Undo", async ({ page }) => {
    await newNote(page, "Oops");
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Note moved to the trash")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await open(page, "notes");
    await expect(page.getByRole("link", { name: /Oops/ })).toBeVisible();
  });

  test("a note is made from a template and downloaded as Markdown", async ({ page }) => {
    await open(page, "notes");
    await page.getByRole("button", { name: "New note from a template" }).click();
    await page.getByRole("button", { name: "Meeting minutes" }).click();
    await expect(page.locator(".titleinput")).toHaveValue("Meeting minutes");
    await settle(page);
    await page.getByRole("button", { name: "More" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download as Markdown" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("Meeting minutes.md");
  });
});
