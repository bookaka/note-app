import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const MAIL_DIR = process.env.E2E_MAIL_DIR ?? "";
// a new address each time the file is loaded: a retry starts from the first test again, and the address of
// the run before already has an account
const EMAIL = `new.person.${Date.now()}@example.test`;
const FIRST = "the first password";
const SECOND = "the second password";

/** The link of the newest email to an address, once `kind` of link has arrived. */
async function linkFor(email: string, kind: "confirm" | "reset"): Promise<string> {
  let link: string | undefined;
  await expect(() => {
    const mails = readdirSync(MAIL_DIR)
      .filter((f) => f.endsWith(".eml"))
      .sort((a, b) => parseInt(b) - parseInt(a))
      // quoted-printable: a soft line break is "=" at the end of the line, "=3D" is "="
      .map((f) =>
        readFileSync(join(MAIL_DIR, f), "utf8").replace(/=\r\n/g, "").replace(/=3D/g, "="),
      )
      .filter((m) => m.includes(`To: <${email}>`) || m.includes(`To: ${email}`));
    link = mails
      .map((m) => new RegExp(`/#/${kind}/[A-Za-z0-9_-]+`).exec(m)?.[0])
      .find((x) => x !== undefined);
    expect(link).toBeDefined();
  }).toPass({ timeout: 15_000 });
  return link!;
}

async function signIn(page: Page, password: string): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(password);
  await page.locator("form.login").getByRole("button", { name: "Sign in", exact: true }).click();
}

async function choosePassword(page: Page, label: string, password: string, button: string) {
  await page.getByLabel(label, { exact: true }).fill(password);
  await page.getByLabel("New password again").fill(password);
  await page.getByRole("button", { name: button }).click();
}

async function hasNoViolations(page: Page): Promise<void> {
  await page.waitForTimeout(500);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)).toEqual([]);
}

test.describe.configure({ mode: "serial" });

test.describe("Accounts by email", () => {
  test("a new person signs up with the link in the email, which works once", async ({ page }) => {
    await page.goto("/#/login");
    await page.getByRole("link", { name: "Create account" }).click();
    // the sign-in page has a field named Email too: wait for the new page before typing
    await expect(page.getByRole("heading", { name: "Create account" })).toBeVisible();
    await page.getByLabel("Email").fill(EMAIL);
    await hasNoViolations(page);
    await page.getByRole("button", { name: "Send link" }).click();
    await expect(page.getByRole("status")).toContainText(EMAIL);

    const link = await linkFor(EMAIL, "confirm");
    await page.goto(link);
    await hasNoViolations(page);
    await choosePassword(page, "Password", "short", "Create account");
    await expect(page.getByRole("alert")).toContainText("12 to 72");
    await choosePassword(page, "Password", FIRST, "Create account");
    await expect(page.locator("nav.nav")).toBeVisible();
    await expect(page.locator(".account")).toContainText(EMAIL);

    // opened again while signed in: it says so instead of offering a second account
    await page.goto(link);
    await expect(page.getByText(`You are signed in as ${EMAIL}`)).toBeVisible();
  });

  test("a used link says so and offers a new one", async ({ page }) => {
    await page.goto(await linkFor(EMAIL, "confirm"));
    await choosePassword(page, "Password", FIRST, "Create account");
    await expect(page.getByRole("alert")).toContainText("expired or was already used");
    await page.getByRole("link", { name: "Send link" }).click();
    await expect(page).toHaveURL(/#\/sign-up/);
  });

  test("a forgotten password is replaced with the link in the email", async ({ page }) => {
    await page.goto("/#/login");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByRole("button", { name: "Send link" }).click();
    await expect(page.getByRole("status")).toContainText(`If ${EMAIL}`);

    await page.goto(await linkFor(EMAIL, "reset"));
    await choosePassword(page, "New password", SECOND, "Save password");
    await expect(page.getByText("Password changed. Sign in with the new one.")).toBeVisible();
    await expect(page).toHaveURL(/#\/login/);

    await signIn(page, FIRST);
    await expect(page.getByRole("alert")).toHaveText("Wrong email or password.");
    await signIn(page, SECOND);
    await expect(page.locator("nav.nav")).toBeVisible();
  });
});
