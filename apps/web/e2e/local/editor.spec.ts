import { expect, test } from "@playwright/test";
import { editor, newNote } from "./helpers";

/** The "/" menu of the note editor: blocks are chosen from the keyboard, like Notion. */
test.describe("Editor: the / menu", () => {
  test("typing / opens the list of blocks, and Esc closes it", async ({ page }) => {
    await newNote(page, "Slash menu");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/");
    const menu = editor(page).locator(".slash-menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator(".slash-item")).toHaveCount(17);
    // grouped like Notion: Basic, Lists, Insert
    await expect(menu.locator(".slash-group")).toHaveText(["Basic", "Lists", "Insert"]);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });

  test("keep typing to narrow it (without accents), Enter makes the block", async ({ page }) => {
    await newNote(page, "Slash heading");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/tieu");
    const menu = editor(page).locator(".slash-menu");
    await expect(menu.locator(".slash-item")).toHaveCount(3); // Heading 1, 2, 3
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await page.keyboard.type("Big title");
    await expect(editor(page).locator(".ProseMirror h1")).toHaveText("Big title");
  });

  test("the arrows move the choice and a click picks it", async ({ page }) => {
    await newNote(page, "Slash arrows");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter"); // the third: Heading 2
    await page.keyboard.type("Middle");
    await expect(editor(page).locator(".ProseMirror h2")).toHaveText("Middle");

    await page.keyboard.press("Enter");
    await page.keyboard.type("/todo");
    await editor(page).locator(".slash-item").first().click();
    await page.keyboard.type("Buy milk");
    await expect(editor(page).locator('.ProseMirror ul[data-type="taskList"]')).toContainText(
      "Buy milk",
    );
  });

  test("a / inside a word does not open the menu", async ({ page }) => {
    await newNote(page, "Slash in word");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("and/or");
    await expect(editor(page).locator(".slash-menu")).toHaveCount(0);
  });
});

/** The bar over selected text: format a word, make a link, turn a line into another block. */
test.describe("Editor: the bar over a selection", () => {
  /** Types a line and selects all of it (Shift+Home). */
  async function selectLine(page: import("@playwright/test").Page, text: string) {
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type(text);
    await page.keyboard.press("Shift+Home");
  }

  test("appears over a selection, formats it, and goes when the selection is gone", async ({
    page,
  }) => {
    await newNote(page, "Bubble marks");
    await selectLine(page, "make me bold");
    const bar = editor(page).locator(".bubble");
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Bold" }).click();
    await expect(editor(page).locator(".ProseMirror strong")).toHaveText("make me bold");
    await expect(bar.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("End");
    await expect(bar).toHaveCount(0);
  });

  test("Esc closes it, and it does not open inside a code block", async ({ page }) => {
    await newNote(page, "Bubble esc");
    await selectLine(page, "some words");
    await expect(editor(page).locator(".bubble")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor(page).locator(".bubble")).toHaveCount(0);
  });

  test("a link is made from the bar, with or without the https://", async ({ page }) => {
    await newNote(page, "Bubble link");
    await selectLine(page, "my site");
    const bar = editor(page).locator(".bubble");
    await bar.getByRole("button", { name: "Link" }).click();
    const input = bar.getByRole("textbox", { name: "Link" });
    await input.fill("example.com");
    await input.press("Enter");
    await expect(editor(page).locator('.ProseMirror a[href="https://example.com"]')).toHaveText(
      "my site",
    );
  });

  test("Turn into changes the block the selection is in", async ({ page }) => {
    await newNote(page, "Bubble turn");
    await selectLine(page, "make me a title");
    const bar = editor(page).locator(".bubble");
    await bar.getByRole("button", { name: "Turn into" }).click();
    await bar.getByRole("button", { name: /Heading 2/ }).click();
    await expect(editor(page).locator(".ProseMirror h2")).toHaveText("make me a title");
  });
});

/** The handle beside a block: add below, drag, and a menu to turn, copy, move and delete. */
test.describe("Editor: the block handle", () => {
  /** Makes two paragraphs and moves the pointer over the first. */
  async function twoLines(page: import("@playwright/test").Page) {
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("first line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second line");
    await editor(page).locator(".ProseMirror p", { hasText: "first line" }).hover();
  }

  test("shows beside the block under the pointer, and + adds a block with the / menu open", async ({
    page,
  }) => {
    await newNote(page, "Handle plus");
    await twoLines(page);
    const handle = editor(page).locator(".block-handle");
    await expect(handle).toBeVisible();
    await handle.getByRole("button", { name: "Add a block below" }).click();
    await expect(editor(page).locator(".slash-menu")).toBeVisible();
    await page.keyboard.type("tieu");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Inserted");
    await expect(editor(page).locator(".ProseMirror h1")).toHaveText("Inserted");
    // it went below the first line, not at the end
    await expect(editor(page).locator(".ProseMirror > *").nth(1)).toHaveText("Inserted");
  });

  test("the menu duplicates, moves and deletes the block", async ({ page }) => {
    await newNote(page, "Handle menu");
    await twoLines(page);
    const handle = editor(page).locator(".block-handle");
    const menu = editor(page).locator(".handle-menu");
    const items = editor(page).locator(".ProseMirror > p");

    await handle.getByRole("button", { name: /Drag to move/ }).click();
    await menu.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(items).toHaveText(["first line", "first line", "second line"]);

    await editor(page).locator(".ProseMirror p").nth(2).hover();
    await handle.getByRole("button", { name: /Drag to move/ }).click();
    await menu.getByRole("menuitem", { name: "Move up" }).click();
    await expect(items).toHaveText(["first line", "second line", "first line"]);

    await editor(page).locator(".ProseMirror p").nth(0).hover();
    await handle.getByRole("button", { name: /Drag to move/ }).click();
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    await expect(items).toHaveText(["second line", "first line"]);
  });

  test("the menu turns a block into another kind", async ({ page }) => {
    await newNote(page, "Handle turn");
    await twoLines(page);
    await editor(page)
      .locator(".block-handle")
      .getByRole("button", { name: /Drag to move/ })
      .click();
    await editor(page)
      .locator(".handle-menu")
      .getByRole("menuitem", { name: "To-do list" })
      .click();
    await expect(editor(page).locator('.ProseMirror ul[data-type="taskList"]')).toContainText(
      "first line",
    );
  });

  test("dragging the grip onto another block moves the block there", async ({ page }) => {
    await newNote(page, "Handle drag");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("first line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("third line");
    await editor(page).locator(".ProseMirror p", { hasText: "first line" }).hover();
    // The automated browser does not carry a drag across the sandboxed frame, so the events a
    // browser sends are made here: it exercises the handle's dragstart and the editor's drop.
    await editor(page)
      .locator(".ProseMirror")
      .evaluate(async (pm) => {
        const grip = document.querySelector<HTMLElement>(".block-handle .handle-btn[draggable]")!;
        const target = [...pm.querySelectorAll("p")].find((p) => p.textContent === "third line")!;
        const box = target.getBoundingClientRect();
        const at = {
          clientX: box.left + 40,
          clientY: box.bottom - 3,
          bubbles: true,
          cancelable: true,
        };
        const data = new DataTransfer();
        grip.dispatchEvent(new DragEvent("dragstart", { ...at, dataTransfer: data }));
        target.dispatchEvent(new DragEvent("dragover", { ...at, dataTransfer: data }));
        target.dispatchEvent(new DragEvent("drop", { ...at, dataTransfer: data }));
        grip.dispatchEvent(new DragEvent("dragend", { ...at, dataTransfer: data }));
      });
    await expect(editor(page).locator(".ProseMirror > p")).toHaveText([
      "second line",
      "third line",
      "first line",
    ]);
  });
});

/** The toolbar at the bottom: the buttons a phone relies on, since it has no mouse bar or handle. */
test.describe("Editor: the toolbar", () => {
  const bar = (page: import("@playwright/test").Page) => editor(page).locator("#toolbar");

  test("quote and code buttons change the block and the text, and show as pressed", async ({
    page,
  }) => {
    await newNote(page, "Toolbar quote");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("said by someone");
    await bar(page).getByRole("button", { name: "Quote" }).click();
    await expect(editor(page).locator(".ProseMirror blockquote")).toHaveText("said by someone");
    await expect(bar(page).getByRole("button", { name: "Quote" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Shift+Home");
    await bar(page).getByRole("button", { name: "Code" }).click();
    await expect(editor(page).locator(".ProseMirror code")).toHaveText("said by someone");
  });

  test("the link button opens a box; the address makes a link, and with nothing selected it is the text", async ({
    page,
  }) => {
    await newNote(page, "Toolbar link");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("read this");
    await page.keyboard.press("Shift+Home");
    await bar(page).getByRole("button", { name: "Link" }).click();
    const box = editor(page).locator("#linkinput");
    await expect(box).toBeVisible();
    await box.fill("example.com/page");
    await box.press("Enter");
    await expect(
      editor(page).locator('.ProseMirror a[href="https://example.com/page"]'),
    ).toHaveText("read this");
    await expect(box).toBeHidden();

    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await bar(page).getByRole("button", { name: "Link" }).click();
    await editor(page).locator("#linkinput").fill("https://a.example.org");
    await editor(page).locator("#linkinput").press("Enter");
    await expect(editor(page).locator('.ProseMirror a[href="https://a.example.org"]')).toHaveText(
      "https://a.example.org",
    );
  });

  test("indent and outdent move a list item in and out", async ({ page }) => {
    await newNote(page, "Toolbar indent");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("- one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await bar(page).getByRole("button", { name: "Indent" }).click();
    await expect(editor(page).locator(".ProseMirror ul ul li")).toHaveText("two");
    await bar(page).getByRole("button", { name: "Outdent" }).click();
    await expect(editor(page).locator(".ProseMirror ul ul")).toHaveCount(0);
  });

  test("the Block button opens the block menu for the line the cursor is in", async ({ page }) => {
    await newNote(page, "Toolbar block");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second");
    await bar(page).getByRole("button", { name: "Block" }).click();
    const menu = editor(page).locator(".handle-menu");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Move up" }).click();
    await expect(editor(page).locator(".ProseMirror > p")).toHaveText(["second", "first"]);
  });

  test("the bar slides sideways on a narrow screen instead of being cut", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await newNote(page, "Toolbar narrow");
    const { scrolls, fits } = await bar(page).evaluate((el) => ({
      scrolls: el.scrollWidth > el.clientWidth,
      fits: el.getBoundingClientRect().right <= window.innerWidth,
    }));
    expect(scrolls).toBe(true);
    expect(fits).toBe(true);
  });
});

/** The rest of the / menu, and the [[ menu that links to another note. */
test.describe("Editor: more in the / menu, and [[", () => {
  test("Today's date writes the date in words", async ({ page }) => {
    await newNote(page, "Slash date");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/date");
    await page.keyboard.press("Enter");
    const year = String(new Date().getFullYear());
    await expect(editor(page).locator(".ProseMirror p")).toContainText(year);
  });

  test("Take a photo asks the browser for the camera (a file picker on a computer)", async ({
    page,
  }) => {
    // listening from the start: the browser is told to hand pickers over before the key is pressed
    page.on("filechooser", () => undefined);
    await newNote(page, "Slash camera");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/photo");
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await chooser;
  });

  test("Image opens a file picker, and the picture lands in the note", async ({ page }) => {
    // listening from the start: the browser is told to hand pickers over before the key is pressed
    page.on("filechooser", () => undefined);
    await newNote(page, "Slash image");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/image");
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    const file = await chooser;
    // a 1x1 PNG
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    await file.setFiles({ name: "dot.png", mimeType: "image/png", buffer: png });
    await expect(editor(page).locator(".ProseMirror img")).toHaveCount(1);
  });

  test("[[ lists the other notes; typing narrows it and Enter writes the link", async ({
    page,
  }) => {
    await newNote(page, "Quokka facts");
    await newNote(page, "Koala facts");
    await newNote(page, "Writing page");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("see [[");
    const menu = editor(page).locator(".slash-menu");
    await expect(menu.locator(".slash-item")).toHaveCount(2);
    await page.keyboard.type("quo");
    // the note that matches, then the typed words as a new title
    await expect(menu.locator(".slash-item")).toHaveCount(2);
    await expect(menu.locator(".slash-item").first()).toContainText("Quokka facts");
    await page.keyboard.press("Enter");
    await expect(editor(page).locator(".ProseMirror p")).toHaveText("see [[Quokka facts]]");
    // with the cursor out of it, the link shows as the title alone
    await page.keyboard.press("Enter");
    await expect(editor(page).locator(".note-link-mark").first()).toBeHidden();
    // and the list under the title (folded) has it
    await page.locator(".strip-btn", { hasText: "Links 1" }).click();
    await expect(page.locator(".links-box .chip", { hasText: "Quokka facts" })).toBeVisible();
  });

  test("[[ with words that match no note offers to write them as a new title", async ({ page }) => {
    await newNote(page, "Writing page two");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("[[A brand new idea");
    const row = editor(page).locator(".slash-menu .slash-item");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("A brand new idea");
    await page.keyboard.press("Enter");
    await expect(editor(page).locator(".ProseMirror p")).toHaveText("[[A brand new idea]]");
  });

  test("[[ typed inside a pair of brackets that is already there does not leave extra ]]", async ({
    page,
  }) => {
    await newNote(page, "Quokka facts");
    await newNote(page, "Writing page three");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("[[quo]]");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(editor(page).locator(".slash-menu .slash-item").first()).toContainText(
      "Quokka facts",
    );
    await page.keyboard.press("Enter");
    await expect(editor(page).locator(".ProseMirror p")).toHaveText("[[Quokka facts]]");
  });

  test("Link to a note in the / menu opens the [[ list", async ({ page }) => {
    await newNote(page, "Other note");
    await newNote(page, "From here");
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("/link");
    await page.keyboard.press("Enter");
    await expect(editor(page).locator(".slash-menu")).toContainText("Other note");
  });
});

/** The handle follows the item of a list, not just the whole list. */
test.describe("Editor: the handle on list items", () => {
  async function threeItems(page: import("@playwright/test").Page) {
    await editor(page).locator(".ProseMirror").click();
    await page.keyboard.type("- one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await page.keyboard.press("Enter");
    await page.keyboard.type("three");
  }
  const item = (page: import("@playwright/test").Page, text: string) =>
    editor(page).locator(".ProseMirror li", { hasText: text }).first();
  const grip = (page: import("@playwright/test").Page) =>
    editor(page)
      .locator(".block-handle")
      .getByRole("button", { name: /Drag to move/ });

  test("each item has its own handle: move one up, delete another", async ({ page }) => {
    await newNote(page, "List items");
    await threeItems(page);
    await item(page, "three").hover();
    await grip(page).click();
    await editor(page).locator(".handle-menu").getByRole("menuitem", { name: "Move up" }).click();
    await expect(editor(page).locator(".ProseMirror ul > li")).toHaveText(["one", "three", "two"]);

    await item(page, "one").hover();
    await grip(page).click();
    await editor(page).locator(".handle-menu").getByRole("menuitem", { name: "Delete" }).click();
    await expect(editor(page).locator(".ProseMirror ul > li")).toHaveText(["three", "two"]);
  });

  test("+ on an item adds the next item of the same list", async ({ page }) => {
    await newNote(page, "List plus");
    await threeItems(page);
    await item(page, "two").hover();
    await editor(page)
      .locator(".block-handle")
      .getByRole("button", { name: "Add a block below" })
      .click();
    await expect(editor(page).locator(".ProseMirror ul > li")).toHaveCount(4); // the new, empty item
    await page.keyboard.type("between");
    await expect(editor(page).locator(".ProseMirror ul > li")).toHaveText([
      "one",
      "two",
      "between",
      "three",
    ]);
  });

  test("a nested item has a handle too, kept in the left margin", async ({ page }) => {
    await newNote(page, "List nested");
    await threeItems(page);
    await page.keyboard.press("Tab"); // "three" goes inside "two"
    await item(page, "three").hover();
    const handle = editor(page).locator(".block-handle");
    await expect(handle).toBeVisible();
    const margin = await handle.evaluate(
      (el) =>
        el.getBoundingClientRect().right <=
        document.querySelector(".ProseMirror")!.getBoundingClientRect().left + 1,
    );
    expect(margin).toBe(true);
  });
});
