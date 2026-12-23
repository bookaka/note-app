import { expect, test, type Page } from "@playwright/test";
import { newNote, open, quickAdd, settle, tick } from "./helpers";

const row = (page: Page, title: string) => page.locator(".row", { hasText: title });
const newTask = (page: Page) => page.getByRole("button", { name: "New task", exact: true });

test.describe("Two tabs", () => {
  test("the tab opened last has the app, and nothing written in the first is lost", async ({
    context,
    page,
  }) => {
    await open(page);
    await quickAdd(page, "Written in the first tab");
    const second = await context.newPage();
    await open(second);
    await expect(row(second, "Written in the first tab")).toBeVisible();
    await expect(page.getByText("calmnote is open in another tab")).toBeVisible();

    await quickAdd(second, "Written in the second tab");
    await page.getByRole("button", { name: "Use it here" }).click();
    await expect(row(page, "Written in the first tab")).toBeVisible();
    await expect(row(page, "Written in the second tab")).toBeVisible();
    await expect(second.getByText("calmnote is open in another tab")).toBeVisible();
  });

  test("a note being typed when another tab opens keeps its title", async ({ context, page }) => {
    await newNote(page, "Half");
    await page.locator(".titleinput").fill("Half and the rest");
    const second = await context.newPage();
    await open(second, "notes");
    await expect(second.getByText("Half and the rest")).toBeVisible();
  });

  test("a tab that does not answer loses the app, and cannot write its old copy over", async ({
    context,
    page,
  }) => {
    await open(page);
    await quickAdd(page, "Before");
    await settle(page);
    const second = await context.newPage();
    // the first tab never hears the question, as when the browser has frozen it
    await second.addInitScript(() => (BroadcastChannel.prototype.postMessage = () => undefined));
    await open(second);
    await expect(page.getByText("calmnote is open in another tab")).toBeVisible();
    await quickAdd(second, "After");
    await settle(second);
    await second.reload();
    await expect(row(second, "Before")).toBeVisible();
    await expect(row(second, "After")).toBeVisible();
  });

  test("a note link does not take the app away", async ({ context, page }) => {
    await open(page);
    const link = await context.newPage();
    await link.goto("/#/s/some-token");
    await link.waitForTimeout(1500);
    await expect(page.locator("nav.nav")).toBeVisible();
  });
});

test.describe("Notes", () => {
  test("a title is kept when the note is left at once", async ({ page }) => {
    await open(page, "notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await page.locator(".titleinput").fill("Quick one");
    await page.evaluate(() => (location.hash = "#/notes"));
    await expect(page.getByText("Quick one")).toBeVisible();
  });

  test("a new note left empty is not kept", async ({ page }) => {
    await newNote(page, "Kept");
    await open(page, "notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await expect(page.locator(".titleinput")).toBeVisible();
    await page.evaluate(() => (location.hash = "#/notes"));
    await expect(page.getByText("Kept")).toBeVisible();
    await expect(page.getByText("Untitled")).toHaveCount(0);
  });

  test("the last tag can be taken off", async ({ page }) => {
    await newNote(page, "Tagged");
    const tags = async () => {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("button", { name: /Edit tags|Tags/i }).click();
      return page.getByRole("dialog").getByPlaceholder("work, ideas");
    };
    const field = await tags();
    await expect(field).toBeFocused();
    await field.fill("work");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await (await tags()).fill("");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More", exact: true })).toBeFocused();
    await expect(await tags()).toHaveValue("");
  });
});

test.describe("Dialogs and the keyboard", () => {
  test("a dialog keeps the focus, ignores the app's keys and gives the focus back", async ({
    page,
  }) => {
    await open(page);
    await newTask(page).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await dialog.getByRole("button", { name: "Close", exact: true }).focus();
    await page.keyboard.press("n");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(newTask(page)).toBeFocused();
  });

  test("a broken address opens the app all the same", async ({ page }) => {
    await open(page, "tag/%");
    await expect(page.getByText("Something broke")).toHaveCount(0);
  });

  test("the command palette opens the task it found", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Find me");
    await page.keyboard.press("Control+k");
    await page.keyboard.type("Find me");
    await page.getByRole("option", { name: /Find me/ }).click();
    await expect(
      page
        .getByRole("dialog")
        .getByPlaceholder("What needs doing?")
        .or(page.getByRole("dialog").locator(".title-field"))
        .first(),
    ).toHaveValue("Find me");
  });
});

test.describe("Tasks", () => {
  test("Escape ends the selection, and Undo leaves what was done before as done", async ({
    page,
  }) => {
    const rowOpen = (title: string) => page.locator(".row-open", { hasText: title });
    await open(page);
    await quickAdd(page, "Was done");
    await quickAdd(page, "Still open");
    await tick(page, "Was done").click();
    await expect(tick(page, "Was done", true)).toBeVisible();
    await rowOpen("Still open").click({ button: "right" });
    await expect(page.locator(".select-bar")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".select-bar")).toHaveCount(0);

    await rowOpen("Still open").click({ button: "right" });
    await rowOpen("Was done").click();
    await expect(page.locator(".select-bar")).toContainText("2");
    await page.locator(".select-bar").getByRole("button", { name: "Done" }).click();
    await expect(tick(page, "Still open", true)).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(tick(page, "Still open")).toBeVisible();
    await expect(tick(page, "Was done", true)).toBeVisible();
  });

  test("the end of a focus session is told on another screen", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const d = new Date();
      const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()]
        .map((n) => String(n).padStart(2, "0"))
        .join("-");
      const endsAt = Date.now() + 2500;
      localStorage.setItem(
        "note.focus",
        JSON.stringify({ mode: "work", endsAt, left: 0, sessions: 0, day }),
      );
    });
    await expect(page.locator(".toast")).toBeVisible({ timeout: 8000 });
    const timer = await page.evaluate(
      () => JSON.parse(localStorage.getItem("note.focus") ?? "{}") as Record<string, unknown>,
    );
    expect(timer).toMatchObject({ mode: "rest", endsAt: null, sessions: 1 });
  });

  test("the calendar's tomorrow is the real one", async ({ page }) => {
    // a Wednesday; the task is on the Friday of that week
    await page.clock.setFixedTime(new Date("2026-11-25T10:00:00+07:00"));
    await open(page);
    await quickAdd(page, "Trip 27/11/2026");
    await open(page, "calendar");
    await page.locator(".cal-day", { hasText: "27" }).first().click();
    await row(page, "Trip").hover();
    await page.getByRole("button", { name: "Move Trip to tomorrow" }).click();
    await page.locator(".cal-day", { hasText: "26" }).first().click();
    await expect(row(page, "Trip")).toBeVisible();
  });

  test("an overdue task dropped on an hour of today moves to today", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1800 });
    await page.clock.setFixedTime(new Date("2026-11-25T10:00:00+07:00"));
    await open(page);
    await quickAdd(page, "Late one 24/11/2026");
    await open(page, "calendar");
    await page.getByRole("button", { name: "Time blocks" }).click();
    const chip = page.locator(".unscheduled .block-chip", { hasText: "Late one" });
    await chip.dragTo(page.locator('.slot[data-hour="14"]'), { targetPosition: { x: 200, y: 3 } });
    await expect(page.locator(".block .block-chip.timed", { hasText: "Late one" })).toBeVisible();
    await open(page);
    await expect(page.getByText("From earlier", { exact: false })).toHaveCount(0);
    await expect(row(page, "Late one")).toContainText("2:00");
  });

  test("a task months away is listed in Upcoming", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-11-25T10:00:00+07:00"));
    await open(page);
    await quickAdd(page, "Passport 4/10/2027");
    await page.getByRole("tab", { name: /^Upcoming/ }).click();
    await expect(row(page, "Passport")).toBeVisible();
  });
});

test.describe("On a phone, in Vietnamese", () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: "vi-VN" });

  test("the Checklist title is whole and not under the buttons", async ({ page }) => {
    await open(page);
    const title = page.locator(".day-hero .title");
    await expect(title).toBeVisible();
    await settle(page);
    const cut = await title.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut).toBe(false);
    const box = (await title.boundingBox())!;
    for (const b of await page.locator(".day-hero .btn").all()) {
      const r = (await b.boundingBox())!;
      const apart =
        r.y >= box.y + box.height - 1 ||
        r.x >= box.x + box.width - 1 ||
        r.y + r.height <= box.y + 1;
      expect(apart).toBe(true);
    }
  });
});
