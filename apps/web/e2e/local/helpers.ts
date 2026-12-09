import { expect, type FrameLocator, type Page } from "@playwright/test";

/** The note editor (it runs in a sandboxed frame). */
export const editor = (page: Page): FrameLocator => page.frameLocator("iframe.editor");

/** Types into the open note's editor. */
export async function typeInNote(page: Page, text: string): Promise<void> {
  const body = editor(page).locator(".ProseMirror");
  await body.click();
  await page.keyboard.type(text);
}

/** Opens the app on a screen and waits until it has started (the sign-in gate is off in this build). */
export async function open(page: Page, hash = ""): Promise<void> {
  await page.goto(`/#/${hash}`);
  await expect(page.locator("nav.nav")).toBeVisible();
}

/**
 * Adds a task with the New task dialog of the Checklist. The words are read like the quick-add of
 * the phone ("Call mom tomorrow 9am #family !"): the day, time and list fill the fields.
 */
export async function quickAdd(page: Page, text: string): Promise<void> {
  await page.getByRole("button", { name: "New task", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByPlaceholder("What needs doing?").fill(text);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
}

/** Makes a new note from the Notes screen, gives it a title and leaves the page on the note. */
export async function newNote(page: Page, title: string): Promise<void> {
  await open(page, "notes");
  await page.getByRole("button", { name: "New note", exact: true }).click();
  await expect(page.locator(".titleinput")).toBeVisible();
  await titleIs(page, title);
}

/** Types the title of the open note and waits until it has been saved (it is saved shortly after typing). */
export async function titleIs(page: Page, title: string): Promise<void> {
  await page.locator(".titleinput").fill(title);
  await page.waitForTimeout(900);
}

/** The round tick of a task (its row also has a button with the same name). */
export const tick = (page: Page, title: string, done = false) =>
  page.locator(`button.tick[aria-label="${title}"][aria-pressed="${done}"]`);

/** Gives the app a moment to save the database to the browser (it does so shortly after a change). */
export const settle = (page: Page) => page.waitForTimeout(2200);
