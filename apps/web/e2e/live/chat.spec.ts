import { expect, test, type Page } from "@playwright/test";
import { newNote, typeInNote } from "../local/helpers";

const EMAIL = process.env.E2E_EMAIL ?? "";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

// Needs the embedding service next to the server, and the stand-in Gemini that scripts/web-e2e.mjs
// starts with it (E2E_EMBED_URL=http://127.0.0.1:8090 after docker compose up -d embed).
test.skip(!process.env.E2E_EMBED_URL, "the embedding service is not running");

async function signIn(page: Page): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.locator("form.login").getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("nav.nav")).toBeVisible();
}

async function ask(page: Page, question: string): Promise<void> {
  await page.getByLabel("Ask about your notes…").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

test("the chat answers from a note with its quote and source, keeps invented points out and marks extras", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await newNote(page, "Nha sĩ");
  await typeInNote(page, "Hẹn khám răng thứ sáu 3 giờ chiều ở phòng khám Nụ Cười.");
  await page.waitForTimeout(1500);

  await page.goto("/#/ask");
  // before the person agrees, nothing is asked: the notice names where the text goes
  await expect(page.getByText("Google Gemini")).toBeVisible();
  await page.getByRole("button", { name: "I agree" }).click();

  // the server reads a note a moment after it arrives (first its title, then the text), so ask
  // again until the answer holds the text
  const log = page.locator(".chat-log");
  await expect(async () => {
    await ask(page, "Do my notes mention the dentist?");
    await expect(log.locator(".chat-bot").last()).toContainText("Hẹn khám răng", {
      timeout: 6000,
    });
  }).toPass({ timeout: 90_000 });
  const first = log.locator(".chat-bot").last();
  await expect(first).toContainText("Hẹn khám răng");
  await expect(first.locator(".chat-cite")).toHaveText("[1]");
  await expect(first.locator(".chat-quote")).toContainText("“Hẹn khám răng thứ sáu 3”");
  await expect(first.locator(".chat-sources a")).toContainText("Nha sĩ");
  await expect(first.locator(".chat-extra")).toHaveCount(0); // not asked for

  // an invented point does not come through: only the supported one is shown
  await ask(page, "bịa tên bác sĩ");
  const second = log.locator(".chat-bot").last();
  await expect(second.locator(".chat-point")).toHaveCount(1);
  await expect(second).not.toContainText("Lan");

  // nothing supported: the chat says so and offers to ask again with suggestions
  await ask(page, "zzz");
  const none = log.locator(".chat-bot").last();
  await expect(none).toContainText("could not find this in your notes");
  await expect(none.locator(".chat-point")).toHaveCount(0);

  // with suggestions on, the extra is shown apart and marked as not from the notes
  await page.getByLabel("Let the AI add suggestions").check();
  await ask(page, "Do my notes mention the dentist?");
  const extra = log.locator(".chat-bot").last().locator(".chat-extra");
  await expect(extra).toContainText("Not from your notes");
  await expect(extra).toContainText("không có trong ghi chú");
});
