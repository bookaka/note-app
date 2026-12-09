import { expect, test, type Page } from "@playwright/test";
import { editor, newNote, open, quickAdd } from "./helpers";

/**
 * The layout holds when the content is awkward: very long words and addresses, every kind of
 * block in a note, long task titles, at the sizes of a desktop, a tablet and two phones, in the
 * light and the dark theme. "Holds" means nothing sticks out sideways (the page, the note's
 * frame) and nothing is cut off from the right edge. Set LAYOUT_SHOTS=<folder> to also save a
 * picture of each case for a person to look at.
 */
const SIZES = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "phone", width: 390, height: 844 },
  { name: "small-phone", width: 320, height: 640 },
];
const SCHEMES = ["light", "dark"] as const;

const LONG_WORD = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(2);
const LONG_URL = "https://example.com/a/very/long/address/" + "segment-".repeat(18) + "end?x=1&y=2";

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.LAYOUT_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

/** What sticks out to the right of the visible page: the page itself and the note's frame. */
async function overflow(page: Page, frame = false): Promise<string[]> {
  const problems: string[] = [];
  const wide = await page.evaluate(() => {
    const el = document.scrollingElement!;
    return el.scrollWidth - el.clientWidth;
  });
  if (wide > 1) problems.push(`the page is ${wide}px wider than the screen`);
  if (frame) {
    const inside = await editor(page)
      .locator("body")
      .evaluate(() => {
        const el = document.scrollingElement!;
        return el.scrollWidth - el.clientWidth;
      });
    if (inside > 1) problems.push(`the note's frame is ${inside}px wider than its width`);
  }
  return problems;
}

/** Makes a block with the "/" menu: types /word, Enter, then the text. */
async function block(page: Page, word: string, text: string): Promise<void> {
  await page.keyboard.type(`/${word}`);
  // Enter picks the menu's first item only once the menu has shown the matches; pressed sooner (a
  // slow machine) it ends the line and "/word" stays in the note as plain text.
  await expect(editor(page).locator(".slash-menu .slash-item.on")).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type(text);
}

for (const scheme of SCHEMES) {
  for (const size of SIZES) {
    test.describe(`${size.name}, ${scheme}`, () => {
      test.use({
        viewport: { width: size.width, height: size.height },
        colorScheme: scheme,
        // The page scrolls smoothly (scroll-behavior: smooth). Playwright scrolls an element into
        // view and clicks at once, so the click lands where the element was while the page is still
        // moving: on a small phone, where a long title pushes the editor below the screen, that was
        // the bottom bar's Search tab. Reduced motion is what the page itself honours.
        contextOptions: { reducedMotion: "reduce" },
        hasTouch: size.width < 800,
        isMobile: size.width < 800,
      });

      test("a note with every kind of block and awkward text stays inside the screen", async ({
        page,
      }) => {
        await newNote(page, `Title ${LONG_WORD}`);
        // focus(), not click(): on a small phone the click has to find the editor below the long
        // title, and a click that lands a little off hits the bottom bar instead, leaving the focus
        // on the page, where "/" is the shortcut for Search and not the start of the slash menu.
        await editor(page).locator(".ProseMirror").focus();
        await expect
          .poll(() => page.evaluate(() => document.activeElement?.tagName))
          .toBe("IFRAME");
        await block(page, "h1", `Heading ${LONG_WORD}`);
        await page.keyboard.press("Enter");
        await page.keyboard.type(`Địa chỉ ${LONG_URL} và emoji 🎉👩‍👩‍👧‍👦 với tiếng Việt có dấu đầy đủ.`);
        await page.keyboard.press("Enter");
        await block(page, "bullet", `Bullet ${LONG_WORD}`);
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await page.keyboard.type("nested item " + "words ".repeat(20));
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await block(page, "number", "first");
        await page.keyboard.press("Enter");
        await page.keyboard.type("second " + LONG_URL);
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await block(page, "todo", `Task ${LONG_WORD} to do`);
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await block(page, "quote", "A quote " + "that goes on and on ".repeat(12));
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await block(page, "code", "const x = " + JSON.stringify("long ".repeat(60)) + ";");
        await page.keyboard.press("ArrowDown");
        await block(page, "table", "");
        // Tab moves to the next cell only once the table is in the note and the cursor is in it;
        // before that it moves the focus out of the note, and the keys that follow are the page's
        // own shortcuts (T, N, "/" ...). So wait for the table, and for the first cell's text.
        await expect(editor(page).locator("table")).toBeVisible();
        await page.keyboard.type(LONG_WORD);
        await expect(editor(page).locator("th, td").first()).toContainText(LONG_WORD.slice(0, 30));
        await page.keyboard.press("Tab");
        await page.keyboard.type("cell " + LONG_URL);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await block(page, "callout", "Callout " + LONG_WORD);
        await page.keyboard.press("ArrowDown");
        await block(page, "toggle", "Toggle " + LONG_WORD);
        await page.waitForTimeout(600);
        await shot(page, `note-${size.name}-${scheme}`);
        expect(await overflow(page, true)).toEqual([]);
      });

      test("a checklist with long and odd titles stays inside the screen", async ({ page }) => {
        test.setTimeout(180_000); // every task goes in through the New task dialog
        await open(page);
        await quickAdd(page, `Task ${LONG_WORD}`);
        await quickAdd(page, `Address ${LONG_URL}`);
        await quickAdd(page, "Tiếng Việt có dấu rất dài ".repeat(8));
        await quickAdd(page, "Emoji 🎉🎉🎉 #work today 9am");
        await quickAdd(page, "Tomorrow 14:30 gặp khách #cong-viec " + "và ".repeat(30));
        for (let i = 1; i <= 10; i++) await quickAdd(page, `Task number ${i}`);
        await page.waitForTimeout(500);
        await shot(page, `checklist-${size.name}-${scheme}`);
        expect(await overflow(page)).toEqual([]);
      });
    });
  }
}

test.describe("Titles and messages on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a long note title wraps onto more lines and shows all of it", async ({ page }) => {
    const title = "Meeting with the product team about the third quarter roadmap and hiring";
    await newNote(page, title);
    const box = page.locator(".titleinput");
    await expect(box).toHaveValue(title);
    const { wraps, cut } = await box.evaluate((el) => ({
      wraps: el.clientHeight > 1.8 * parseFloat(getComputedStyle(el).lineHeight),
      cut: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
    }));
    expect(wraps).toBe(true);
    expect(cut).toBe(false);
  });

  test("the message after adding a task is as wide as its text, not squeezed", async ({ page }) => {
    await open(page);
    await quickAdd(page, "Pay the electricity bill tomorrow");
    const toast = page.locator(".toast");
    await expect(toast).toBeVisible();
    const lines = await toast.evaluate((el) => {
      const text = el.firstElementChild ?? el;
      return Math.round(
        text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight || "20"),
      );
    });
    expect(lines).toBeLessThanOrEqual(1);
  });

  test("the note's editor ends above the bottom bar, so its toolbar can be reached", async ({
    page,
  }) => {
    await newNote(page, "Short");
    const { frameBottom, barTop } = await page.evaluate(() => ({
      frameBottom: document.querySelector("iframe.editor")!.getBoundingClientRect().bottom,
      barTop: document.querySelector("nav.nav")!.getBoundingClientRect().top,
    }));
    expect(frameBottom).toBeLessThanOrEqual(barTop + 1);
  });
});
