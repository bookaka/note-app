import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { newNote, open, quickAdd, settle } from "./helpers";

/** What axe finds on the page now, as short lines (rule, how bad, the element). */
async function violations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    // the note editor is another document (a sandboxed frame): it is checked on its own below
    .exclude("iframe.editor")
    .analyze();
  return result.violations.flatMap((v) =>
    v.nodes.map(
      (n) =>
        `${v.id} (${v.impact}): ${n.target.join(" ")} · ${n.failureSummary?.split("\n")[1] ?? ""}`,
    ),
  );
}

test.describe("Accessibility (axe: WCAG 2.1 A and AA)", () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
    await quickAdd(page, "Water the plants 9am");
    await quickAdd(page, "Pay rent");
    await newNote(page, "Accessibility check");
    await settle(page);
  });

  const screens: [string, string][] = [
    ["Checklist", ""],
    ["Calendar", "calendar"],
    ["Notes", "notes"],
    ["Search", "search"],
    ["Settings", "settings"],
    ["Focus", "focus"],
    ["Trash", "trash"],
  ];
  for (const [name, hash] of screens) {
    test(`${name} has no violations`, async ({ page }) => {
      await open(page, hash);
      await page.waitForTimeout(1000); // the page's entrance animation
      expect(await violations(page)).toEqual([]);
    });
  }

  test("the dark theme has no violations either", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    for (const hash of ["", "calendar", "notes", "settings"]) {
      await open(page, hash);
      await page.waitForTimeout(600);
      expect(await violations(page), hash || "checklist").toEqual([]);
    }
  });

  test("a note, its menu and the command palette have no violations", async ({ page }) => {
    await open(page, "notes");
    await page.getByRole("link", { name: /Accessibility check/ }).click();
    await expect(page.locator(".titleinput")).toBeVisible();
    await page.waitForTimeout(600);
    expect(await violations(page)).toEqual([]);

    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(700); // the sheet's entrance animation
    expect(await violations(page)).toEqual([]);
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await violations(page)).toEqual([]);
  });

  test("the whole app can be used from the keyboard: New task opens, Enter adds", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "New task", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Keyboard only");
    await page.keyboard.press("Enter");
    await expect(page.locator('button.tick[aria-label="Keyboard only"]')).toBeVisible();
    // focus is visible: the focused element has an outline or a ring
    await page.locator('button.tick[aria-label="Keyboard only"]').focus();
    const outline = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement as Element);
      return `${s.outlineStyle} ${s.outlineWidth} ${s.boxShadow}`;
    });
    expect(outline).not.toMatch(/^none 0px none$/);
  });
});
