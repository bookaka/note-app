import { expect, test, type Page } from "@playwright/test";
import { newNote, open, quickAdd, typeInNote } from "../local/helpers";

const EMAIL = process.env.E2E_EMAIL ?? "";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

// Needs the embedding service next to the server: scripts/web-e2e.mjs starts the server with it when
// E2E_EMBED_URL is set (docker compose up -d embed, then E2E_EMBED_URL=http://127.0.0.1:8090).
test.skip(!process.env.E2E_EMBED_URL, "the embedding service is not running");

async function signIn(page: Page): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.locator("form.login").getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("nav.nav")).toBeVisible();
}

test("a question in other words finds the note, and a question about tasks lists them", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await newNote(page, "Thuê nhà");
  await typeInNote(page, "Chủ nhà báo tăng tiền thuê từ 4 lên 5 triệu một tháng từ đầu năm sau.");
  await page.waitForTimeout(1500);
  await newNote(page, "Xe máy");
  await typeInNote(page, "Sáng nay Honda Vision chết máy giữa đường, phải dắt ra tiệm sửa.");
  await page.waitForTimeout(1500);
  await open(page);
  await quickAdd(page, "Call Lan today");

  await open(page, "search");
  const box = page.getByLabel("Search", { exact: true });
  // the server reads a note a moment after it arrives, so ask again until it has
  let tries = 0;
  await expect(async () => {
    await box.fill(`giá phòng tăng bao nhiêu${" ".repeat(++tries)}`);
    await expect(page.getByTestId("meaning-hits")).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const hits = page.getByTestId("meaning-hits");
  await expect(hits.locator(".hit").first()).toContainText("Thuê nhà");
  await expect(hits.locator(".hit").first()).toContainText("5 triệu");

  await box.fill("xe bị hỏng");
  await expect(page.getByTestId("meaning-hits").locator(".hit").first()).toContainText("Xe máy", {
    timeout: 15_000,
  });
  await page.getByTestId("meaning-hits").locator(".hit").first().click();
  await expect(page.locator(".titleinput")).toHaveValue("Xe máy");

  // a question about what to do comes from the task list, on this device
  await open(page, "search");
  await page.getByLabel("Search", { exact: true }).fill("what do I need to do today");
  await expect(page.getByTestId("intent-tasks")).toContainText("Call Lan");
});
