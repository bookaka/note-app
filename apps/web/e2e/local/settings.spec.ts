import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { text, utf8, writeZip } from "../../src/zip";
import { newNote, open, quickAdd, settle, tick, typeInNote } from "./helpers";

test.describe("Settings", () => {
  test("an uncaught error is kept in the on-device log and can be cleared", async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("e2e boom for ada@example.com");
      }, 0);
    });
    await open(page, "settings");
    await expect(page.getByText("1 recent errors")).toBeVisible();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByText("No errors")).toBeVisible();
  });

  test("? lists the keyboard shortcuts, and one of them works", async ({ page }) => {
    await open(page);
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText("Keyboard shortcuts");
    await expect(sheet).toContainText("Command palette");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await page.keyboard.press("/");
    await expect(page.getByRole("heading", { name: "Search" })).toBeVisible();
  });

  test("appearance and language change the page at once and are remembered", async ({ page }) => {
    await open(page, "settings");
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "Tiếng Việt" }).click();
    await expect(page.getByRole("heading", { name: "Cài đặt" })).toBeVisible();
    await settle(page);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("heading", { name: "Cài đặt" })).toBeVisible();
  });

  test("everything can be downloaded as a zip with the notes as Markdown", async ({ page }) => {
    await newNote(page, "Backup me");
    await typeInNote(page, "some words to keep");
    await settle(page);
    await open(page, "settings");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download everything (zip)" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^notes-backup-\d{4}-\d{2}-\d{2}\.zip$/);
    const bytes = await readFile((await download.path()) ?? "");
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.toString("latin1")).toContain("Backup me.md");
    expect(bytes.toString("utf8")).toContain("some words to keep");
  });

  test("a zip of Markdown files becomes folders and notes with real blocks", async ({ page }) => {
    const zip = writeZip([
      {
        name: "Import Test/Intro 0123456789abcdef0123456789abcdef.md",
        data: utf8("# Intro\n\nHello **world**\n\n- a\n- b\n"),
      },
      { name: "Import Test/Sub/Second.md", data: utf8("Second note") },
    ]);
    await open(page, "settings");
    await page.locator('label:has-text("Import notes or tasks") input[type=file]').setInputFiles({
      name: "import.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(zip),
    });
    await expect(page.getByText("Imported 2 notes")).toBeVisible({ timeout: 30_000 });
    await open(page, "notes");
    await page.locator("a.link-row", { hasText: "Import Test" }).click();
    await page.locator("a.link-row", { hasText: "Intro" }).click();
    const body = page.frameLocator("iframe.editor");
    await expect(body.locator("h1")).toHaveText("Intro");
    await expect(body.locator("strong")).toHaveText("world");
    await expect(body.locator("li")).toHaveCount(2);
    expect(text(utf8("ok"))).toBe("ok");
  });

  test("Keep, Evernote and Todoist exports become notes, tags and tasks", async ({ page }) => {
    const keep = JSON.stringify({
      title: "Keep list",
      listContent: [{ text: "from keep", isChecked: false }],
      labels: [{ name: "kept" }],
    });
    const enex =
      "<en-export><note><title>Ever note</title><content><![CDATA[<en-note><div>evernote text</div></en-note>]]></content></note></en-export>";
    const csv = [
      "TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE",
      "task,Todoist chore,,4,1,me,,,en,",
    ].join("\n");
    await open(page, "settings");
    await page.locator('label:has-text("Import notes or tasks") input[type=file]').setInputFiles([
      { name: "Keep list.json", mimeType: "application/json", buffer: Buffer.from(keep) },
      { name: "Work.enex", mimeType: "text/xml", buffer: Buffer.from(enex) },
      { name: "Inbox.csv", mimeType: "text/csv", buffer: Buffer.from(csv) },
    ]);
    await expect(page.getByText("Imported 2 notes and 1 tasks")).toBeVisible({ timeout: 30_000 });
    await open(page, "notes");
    await expect(page.locator("a.link-row", { hasText: "Google Keep" })).toBeVisible();
    await expect(page.locator("a.link-row", { hasText: "Work" })).toBeVisible();
    // The task has no date, so it is not in the Checklist's Today tab. Where else it shows depends
    // on the hour (after 4:00 the Plan screen opens by itself and offers it), so look it up.
    await open(page, "search");
    await page.getByRole("textbox").fill("Todoist chore");
    await expect(page.getByText("Todoist chore")).toBeVisible();
  });

  test("the landing page is not shown to someone who is in the app", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { name: /Your day and your notes/ })).toHaveCount(0);
  });

  test("a task done today shows in the Done group and the reading view prints a note", async ({
    page,
  }) => {
    await open(page);
    await quickAdd(page, "Tidy desk");
    await tick(page, "Tidy desk").click();
    await expect(page.getByText("Done", { exact: true }).first()).toBeVisible();
    await newNote(page, "Readable");
    await typeInNote(page, "reading text");
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Reading view" }).click();
    await expect(page.locator("iframe.reader")).toBeVisible();
  });
});
