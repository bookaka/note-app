import { expect, test } from "@playwright/test";
import { editor, newNote, open, quickAdd, settle, tick } from "./helpers";

test.use({ viewport: { width: 1280, height: 700 } });

/** The things that looked off on a desktop screen: kept from coming back. */
test.describe("Breadcrumb and back", () => {
  test("a note always shows where it is, with a way back", async ({ page }) => {
    await newNote(page, "Top note");
    const crumbs = page.locator("nav.crumbs");
    await expect(crumbs).toBeVisible();
    await expect(crumbs.getByRole("link", { name: "Notes", exact: true })).toBeVisible();
    const back = crumbs.getByRole("link", { name: "Back" });
    await expect(back).toHaveAttribute("href", "#/notes");
    await back.click();
    await expect(page).toHaveURL(/#\/notes$/);
  });

  test("a sub-page's way back is its parent, and the arrows sit on the middle of the words", async ({
    page,
  }) => {
    await newNote(page, "Parent page");
    await page.getByRole("button", { name: /add a sub-page/i }).click();
    const crumbs = page.locator("nav.crumbs");
    const parent = crumbs.getByRole("link", { name: "Parent page" });
    await expect(parent).toBeVisible();
    await expect(crumbs.getByRole("link", { name: "Back" })).toHaveAttribute("href", /#\/note\//);
    // each step is a row whose items are centred on one line: the arrow cannot sit higher or lower
    const rows = await crumbs.locator("li").evaluateAll((items) =>
      items.map((li) => {
        const link = li.querySelector("a")!.getBoundingClientRect();
        const box = li.getBoundingClientRect();
        return {
          align: getComputedStyle(li).alignItems,
          display: getComputedStyle(li).display,
          // the word's middle against the row's middle
          off: Math.abs(link.top + link.height / 2 - (box.top + box.height / 2)),
        };
      }),
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const r of rows) {
      expect(r.display).toBe("flex");
      expect(r.align).toBe("center");
      expect(r.off).toBeLessThan(1);
    }
    await crumbs.getByRole("link", { name: "Back" }).click();
    await expect(page.locator(".titleinput")).toHaveValue("Parent page");
  });
});

test.describe("The tick of a note's checklist", () => {
  test("is centred on the first line of its text, also when the text wraps", async ({ page }) => {
    await newNote(page, "Ticks");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/todo");
    await page.keyboard.press("Enter");
    await page.keyboard.type("short");
    await page.keyboard.press("Enter");
    await page.keyboard.type(
      "a long item that goes on and on and on, long enough to need a second line in the page, so the box must stay beside the first line only",
    );
    const offsets = await editor(page)
      .locator("body")
      .evaluate(() =>
        [...document.querySelectorAll('ul[data-type="taskList"] li')].map((li) => {
          const box = li.querySelector("input")!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(li.querySelector("div p")!);
          const line = range.getClientRects()[0]!;
          return Math.abs(box.top + box.height / 2 - (line.top + line.height / 2));
        }),
      );
    expect(offsets).toHaveLength(2);
    for (const off of offsets) expect(off).toBeLessThanOrEqual(2);
  });
});

test.describe("The New task dialog", () => {
  test("its fields are as tall as each other and the columns as wide", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    const boxes = await sheet.locator(".task-form .field").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return {
          h: Math.round(r.height),
          w: Math.round(r.width),
          title: el.classList.contains("title-field"),
        };
      }),
    );
    const fields = boxes.filter((b) => !b.title);
    expect(fields.length).toBeGreaterThanOrEqual(6);
    expect(new Set(fields.map((b) => b.h)).size).toBe(1);
    // date and repeat, start and end, list and priority are pairs of the same width
    const widths = fields.filter((b) => b.w < 400).map((b) => b.w);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    // the date starts on a day, not on mm/dd/yyyy
    await expect(sheet.locator('input[type="date"]')).not.toHaveValue("");
    // the dialog is a good size: not a narrow strip
    const dialog = await sheet.evaluate((el) => el.getBoundingClientRect().width);
    expect(dialog).toBeGreaterThanOrEqual(520);
  });
});

test.describe("Calendar: month and year", () => {
  test("the month and year are a button that opens a choice of both", async ({ page }) => {
    await open(page, "calendar");
    await page.locator("button.cal-title").click();
    const pick = page.getByRole("dialog", { name: "Choose month and year" });
    await expect(pick).toBeVisible();
    await pick.getByRole("textbox", { name: "Year" }).fill("2031");
    await pick.getByRole("button", { name: "March" }).click();
    await expect(pick).toHaveCount(0);
    await expect(page.locator("button.cal-title .sub")).toHaveText("2031");
    await expect(page.locator("button.cal-title .title")).toHaveText("March");
    // the chosen day is in that month, and the arrows go on from there
    await page.getByRole("button", { name: "Next week" }).click();
    await expect(page.locator("button.cal-title .sub")).toHaveText("2031");
  });

  test("the year can be stepped, Esc closes the choice, and outside a click closes it", async ({
    page,
  }) => {
    await open(page, "calendar");
    const year = Number(await page.locator("button.cal-title .sub").textContent());
    await page.locator("button.cal-title").click();
    const pick = page.getByRole("dialog", { name: "Choose month and year" });
    await pick.getByRole("button", { name: "Next year" }).click();
    await expect(pick.getByRole("textbox", { name: "Year" })).toHaveValue(String(year + 1));
    await page.keyboard.press("Escape");
    await expect(pick).toHaveCount(0);
    await page.locator("button.cal-title").click();
    await expect(pick).toBeVisible();
    await page.getByRole("heading", { name: /Calendar|Checklist/ }).count();
    await page.mouse.click(1000, 600);
    await expect(pick).toHaveCount(0);
  });
});

test.describe("Focus: the length of a session", () => {
  test("is the person's choice, kept across a reload, and cannot change while running", async ({
    page,
  }) => {
    await open(page, "focus");
    const time = page.locator(".focus-time b");
    await expect(time).toHaveText("25:00");
    const plan = page.getByRole("group", { name: "Lengths of a session" });
    await plan.getByRole("button", { name: "45", exact: true }).click();
    await expect(time).toHaveText("45:00");
    // any whole number of minutes
    const custom = plan.getByLabel("Focus: minutes");
    await custom.fill("50");
    await custom.press("Enter");
    await expect(time).toHaveText("50:00");
    // a length that is not allowed goes back to the last good one
    await custom.fill("0");
    await custom.blur();
    await expect(custom).toHaveValue("50");
    await plan.getByLabel("Break: minutes").fill("7");
    await plan.getByLabel("Break: minutes").press("Enter");
    await page.reload();
    await expect(page.locator(".focus-time b")).toHaveText("50:00");
    await page.getByRole("button", { name: "Break", exact: true }).first().click();
    await expect(page.locator(".focus-time b")).toHaveText("07:00");
    await page.getByRole("button", { name: "Focus", exact: true }).first().click();
    await page.getByRole("button", { name: "Start" }).click();
    await expect(plan.getByLabel("Focus: minutes")).toBeDisabled();
  });
});

test.describe("The page does not move when a scrollbar comes or goes", () => {
  test("the column stays where it is between a short screen and a long one", async ({ page }) => {
    await open(page, "focus");
    const left = async () =>
      page.evaluate(() => document.querySelector(".page")!.getBoundingClientRect().left);
    const short = await left();
    await open(page);
    for (let i = 1; i <= 14; i++) await quickAdd(page, `Filler task ${i}`);
    const tall = await page.evaluate(
      () => document.scrollingElement!.scrollHeight > document.scrollingElement!.clientHeight,
    );
    expect(tall).toBe(true);
    expect(Math.abs((await left()) - short)).toBeLessThan(0.5);
    // and the dialogs that scroll keep their room too
    await page.getByRole("button", { name: "New task", exact: true }).click();
    expect(Math.abs((await left()) - short)).toBeLessThan(0.5);
  });
});

test.describe("The Checklist at rest", () => {
  test("an empty day has a greeting and no 0/0 ring; finishing everything turns the ring into a tick", async ({
    page,
  }) => {
    await open(page);
    await expect(page.locator(".hero .ring")).toHaveCount(0);
    await expect(page.locator(".hero .sub").first()).toContainText(
      /Good (morning|afternoon|evening)/,
    );
    await quickAdd(page, "Water the plants");
    await expect(page.locator(".hero .ring")).toBeVisible();
    await tick(page, "Water the plants").click();
    await expect(page.locator(".ring-done")).toBeVisible();
    await expect(page.getByText("All done. Time to rest.")).toBeVisible();
  });

  test("the sidebar has one Search: the box, not a second link (the phone keeps its tab)", async ({
    page,
  }) => {
    await open(page);
    await expect(page.locator(".nav a", { hasText: "Search" })).toBeHidden();
    await expect(page.locator(".nav-search")).toBeVisible();
  });
});

test.describe("Tasks from earlier", () => {
  test("are one calm card with a few ways out, and letting go can be undone", async ({ page }) => {
    await open(page);
    const d = new Date();
    d.setDate(d.getDate() - 2);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByPlaceholder("What needs doing?").fill("Fix the bike");
    await sheet.locator('input[type="date"]').fill(day);
    await sheet.getByRole("button", { name: "Save" }).click();
    const card = page.locator(".earlier");
    await expect(card).toContainText("From earlier · 1");
    await card.getByRole("button", { name: "Let go" }).click();
    await expect(page.locator(".earlier")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".earlier")).toBeVisible();
    await card.getByRole("button", { name: "Move to today" }).click();
    await expect(page.locator(".earlier")).toHaveCount(0);
    await expect(tick(page, "Fix the bike")).toBeVisible();
  });
});

test.describe("Focus from a task", () => {
  test("F on a task opens Focus with that task first", async ({ page }) => {
    await open(page);
    await quickAdd(page, "First thing");
    await quickAdd(page, "Second thing");
    await tick(page, "Second thing").focus();
    await page.keyboard.press("f");
    await expect(page).toHaveURL(/#\/focus$/);
    await expect(page.locator(".focus-task .name").first()).toHaveText("Second thing");
  });
});

test.describe("A task from the keyboard and the mouse", () => {
  test("D ticks the task, T moves it to tomorrow (and does not open New task)", async ({
    page,
  }) => {
    await open(page);
    await quickAdd(page, "Keys one");
    await quickAdd(page, "Keys two");
    await tick(page, "Keys one").focus();
    await page.keyboard.press("d");
    await expect(tick(page, "Keys one", true)).toBeVisible();
    // the task moved to the finished group: the keyboard goes back to it
    await tick(page, "Keys one", true).focus();
    await page.keyboard.press("d");
    await expect(tick(page, "Keys one", false)).toBeVisible();
    await tick(page, "Keys two").focus();
    await page.keyboard.press("t");
    await expect(page.getByText("Moved 1 to tomorrow")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(tick(page, "Keys two")).toHaveCount(0);
  });

  test("hovering a task shows Focus and Tomorrow buttons", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Hover me");
    const row = page.locator(".row", { hasText: "Hover me" });
    await row.hover();
    await row.getByRole("button", { name: /Move Hover me to tomorrow/ }).click();
    await expect(page.getByText("Moved 1 to tomorrow")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await row.hover();
    await row.getByRole("button", { name: /Focus on Hover me/ }).click();
    await expect(page).toHaveURL(/#\/focus$/);
  });
});

test.describe("The New task line", () => {
  test("tints what it understood behind the words", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const line = page.getByPlaceholder("What needs doing?");
    await line.pressSequentially("call client tomorrow 9-10am #work");
    const marks = page.locator(".hl-back mark");
    await expect(marks).toHaveCount(3);
    await expect(marks.nth(0)).toHaveText("tomorrow");
    await expect(page.locator(".hl-back mark.hl-list")).toHaveText("#work");
    // the tint sits under the words: the same box as the typed text, not beside it
    const [a, b] = await Promise.all([
      marks.nth(0).boundingBox(),
      line.evaluate((el) => el.getBoundingClientRect().toJSON()),
    ]);
    expect(a!.y).toBeGreaterThan(b.y);
    expect(a!.y + a!.height).toBeLessThan(b.y + b.height);
  });
});

test.describe("Plan my day", () => {
  test("picks from what has no day, orders it and starts the day", async ({ page }) => {
    await open(page);
    // two ideas with no day: made in Upcoming/No date by leaving the date out
    for (const title of ["Read 30 minutes", "Call mom"]) {
      await page.getByRole("button", { name: "New task", exact: true }).click();
      const sheet = page.getByRole("dialog");
      await sheet.getByPlaceholder("What needs doing?").fill(title);
      await sheet.locator('input[type="date"]').fill("");
      await sheet.getByRole("button", { name: "Save" }).click();
      await expect(sheet).toHaveCount(0);
    }
    await page.getByRole("link", { name: "Plan my day" }).click();
    await expect(page.getByRole("heading", { name: "Plan my day" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Call mom" }).click();
    await page.getByRole("checkbox", { name: "Read 30 minutes" }).click();
    await page.getByRole("button", { name: "Next · 2 picked" }).click();
    await page.getByRole("button", { name: "Move down: Read 30 minutes" }).click();
    await page.getByRole("button", { name: "Start my day" }).click();
    await expect(page).toHaveURL(/#\/$/);
    const names = await page.locator(".row .name").allTextContents();
    expect(names.indexOf("Call mom")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("Call mom")).toBeLessThan(names.indexOf("Read 30 minutes"));
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".row .name", { hasText: "Call mom" })).toHaveCount(0);
  });
});

test.describe("Review", () => {
  test("shows the day and the week, moves what is open, and logs one line", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Pay rent");
    await quickAdd(page, "Water plants");
    await tick(page, "Pay rent").click();
    await page.getByRole("link", { name: "Review", exact: true }).click();
    await expect(page.getByText("1 of 2 done")).toBeVisible();
    await expect(page.getByText("1 tasks done")).toBeVisible();
    await page.getByRole("button", { name: "Tomorrow", exact: false }).first().click();
    await expect(page.getByText("Nothing left open. Nicely done.")).toBeVisible();
    await page.getByLabel("One line about today (optional)").fill("slow but steady");
    await page.getByRole("button", { name: "Add to Daily log" }).click();
    await expect(page.getByText("Added to your Daily log")).toBeVisible();
    await open(page, "notes");
    await expect(page.getByText("Daily log").first()).toBeVisible();
  });
});

test.describe("A new empty note", () => {
  test("says how to start, and the hint goes once there is text", async ({ page }) => {
    await newNote(page, "Hint note");
    const hint = page.locator(".empty-hint");
    await expect(hint).toContainText("Start typing, or press /");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("hello");
    await expect(hint).toHaveCount(0);
  });
});

test.describe("Starting an empty note", () => {
  test("a starter chip fills the note with its blocks and the hint goes", async ({ page }) => {
    await open(page);
    await newNote(page, "Starter");
    await page.getByRole("button", { name: "Meeting notes" }).click();
    await expect(editor(page).locator(".ProseMirror h2").first()).toHaveText("Attendees");
    await expect(page.locator(".empty-hint")).toHaveCount(0);
  });
});

test.describe("Plan my day opens by itself", () => {
  test("once on the first look of a day, when there is something to choose from", async ({
    page,
  }) => {
    // the clock is the middle of a day, so the test does not depend on when it runs
    await page.clock.setFixedTime(new Date(2026, 11, 8, 10, 0));
    await open(page);
    await page.getByRole("button", { name: "New task", exact: true }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByPlaceholder("What needs doing?").fill("An idea");
    await sheet.locator('input[type="date"]').fill("");
    await sheet.getByRole("button", { name: "Save" }).click();
    await settle(page);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Plan my day" })).toBeVisible();
    await settle(page);
    await page.goto("about:blank");
    await open(page);
    await expect(page.getByRole("heading", { name: "Checklist" })).toBeVisible();
  });
});
