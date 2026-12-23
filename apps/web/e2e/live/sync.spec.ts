import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { quickAdd } from "../local/helpers";

const EMAIL = process.env.E2E_EMAIL ?? "";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

async function signIn(page: Page, password = PASSWORD): Promise<void> {
  await page.goto("/#/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(password);
  await page.locator("form.login").getByRole("button", { name: "Sign in", exact: true }).click();
}

/** A second browser profile, signed in: another device of the same person. */
async function device(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ locale: "en-US", timezoneId: "Asia/Ho_Chi_Minh" });
  const page = await context.newPage();
  if (process.env.E2E_DEBUG) {
    page.on("console", (m) => console.log("console:", m.type(), m.text()));
    page.on("websocket", (ws) => {
      console.log("websocket:", ws.url());
      ws.on("close", () => console.log("websocket closed"));
      ws.on("framesent", (f) => console.log("  sent:", String(f.payload).slice(0, 140)));
      ws.on("framereceived", (f) => console.log("  received:", String(f.payload).slice(0, 140)));
      ws.on("socketerror", (e) => console.log("websocket error:", e));
    });
  }
  await signIn(page);
  await expect(page.locator("nav.nav")).toBeVisible();
  return page;
}

/** Opens the app again and waits for its list: counting before that would always find nothing. */
async function reload(page: Page): Promise<void> {
  await page.reload();
  await expect(page.locator("nav.nav")).toBeVisible();
  await page.waitForTimeout(1500); // what changed elsewhere comes with the first sync
}

test.describe.configure({ mode: "serial" });

test.describe("Signing in", () => {
  test("a visitor sees the landing page, and a wrong password is refused", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Your day and your notes/ })).toBeVisible();
    await expect(page.getByText("Offline first, in sync everywhere")).toBeVisible();
    await page.getByRole("button", { name: "Sign in" }).first().click();
    await expect(page).toHaveURL(/#\/login/);

    await signIn(page, "not-the-password");
    await expect(page.getByRole("alert")).toHaveText("Wrong email or password.");
    await expect(page.locator("nav.nav")).toHaveCount(0);
  });

  test("the landing page and the sign-in page have no accessibility violations, light and dark", async ({
    page,
  }) => {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const hash of ["", "login"]) {
        await page.goto(`/#/${hash}`);
        await page.waitForTimeout(1500); // the entrance animations
        const result = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();
        const found = result.violations.flatMap((v) =>
          v.nodes.map(
            (n) => `${v.id}: ${n.target.join(" ")} · ${n.failureSummary?.split("\n")[1] ?? ""}`,
          ),
        );
        expect(found, `${scheme} /${hash}`).toEqual([]);
      }
    }
  });

  test("the language switch changes the landing page", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Language" }).click();
    await expect(page.getByRole("heading", { name: /Một ngày và những ghi chú/ })).toBeVisible();
  });

  test("the right password opens the app, which stays open after a reload", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("nav.nav")).toBeVisible();
    await expect(page.getByText(EMAIL)).toBeVisible();
    await page.reload();
    await expect(page.locator("nav.nav")).toBeVisible();
  });

  test("a server without Google says so on the sign-in page", async ({ page }) => {
    await page.goto("/#/login");
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    await expect(page.getByRole("alert")).toHaveText("This server does not offer Google sign-in.");
  });

  test("signing out returns to the landing page", async ({ page }) => {
    await signIn(page);
    await page.locator('nav.nav a[href="#/settings"]').click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: /Your day and your notes/ })).toBeVisible();
  });
});

test.describe("Two devices of one person", () => {
  test("a task added on one shows on the other", async ({ browser }) => {
    const a = await device(browser);
    const b = await device(browser);
    await quickAdd(a, "Sync task from A");
    await expect(a.locator("button.tick", { hasText: "" }).first()).toBeVisible();
    await expect
      .poll(
        async () => {
          await reload(b);
          return b.getByRole("button", { name: "Sync task from A" }).count();
        },
        { timeout: 45_000, intervals: [2000] },
      )
      .toBeGreaterThan(0);

    // ticking it on B reaches A
    await b.locator('button.tick[aria-label="Sync task from A"]').click();
    await expect
      .poll(
        async () => {
          await reload(a);
          return a
            .locator('button.tick[aria-label="Sync task from A"][aria-pressed="true"]')
            .count();
        },
        { timeout: 45_000, intervals: [2000] },
      )
      .toBe(1);
    await a.context().close();
    await b.context().close();
  });

  test("a note written on one is read on the other, with a sub-page and a colour", async ({
    browser,
  }) => {
    const a = await device(browser);
    const b = await device(browser);
    await a.goto("/#/notes");
    await a.getByRole("button", { name: "New note", exact: true }).click();
    await a.locator(".titleinput").fill("Shared across devices");
    await a.waitForTimeout(900);
    await a.frameLocator("iframe.editor").locator(".ProseMirror").click();
    await a.keyboard.type("Hello from device A");
    await a.getByRole("button", { name: "Add a sub-page" }).click();
    await a.locator(".titleinput").fill("Inner page");
    await a.waitForTimeout(900);
    await a.goBack();

    await expect
      .poll(
        async () => {
          await b.goto("/#/notes");
          await reload(b);
          return b.locator("a.link-row", { hasText: "Shared across devices" }).count();
        },
        { timeout: 60_000, intervals: [2500] },
      )
      .toBeGreaterThan(0);
    await b.locator("a.link-row", { hasText: "Shared across devices" }).click();
    await expect(b.frameLocator("iframe.editor").getByText("Hello from device A")).toBeVisible({
      timeout: 30_000,
    });
    await expect(b.locator(".chip", { hasText: "Inner page" })).toBeVisible({ timeout: 45_000 });
    await a.context().close();
    await b.context().close();
  });

  test("a note typed on one appears on the other while both have it open", async ({ browser }) => {
    const a = await device(browser);
    const b = await device(browser);
    await a.goto("/#/notes");
    await a.getByRole("button", { name: "New note", exact: true }).click();
    await a.locator(".titleinput").fill("Live note");
    await a.waitForTimeout(900);
    await a.frameLocator("iframe.editor").locator(".ProseMirror").click();
    await a.keyboard.type("first line");
    await expect
      .poll(
        async () => {
          await b.goto("/#/notes");
          await reload(b);
          return b.locator("a.link-row", { hasText: "Live note" }).count();
        },
        { timeout: 60_000, intervals: [2500] },
      )
      .toBeGreaterThan(0);
    await b.locator("a.link-row", { hasText: "Live note" }).click();
    await expect(b.frameLocator("iframe.editor").getByText("first line")).toBeVisible({
      timeout: 30_000,
    });
    // now typing on A reaches B without a reload (the live connection)
    await a.keyboard.type(" and then more");
    await expect(b.frameLocator("iframe.editor").getByText("first line and then more")).toBeVisible(
      { timeout: 20_000 },
    );
    await a.context().close();
    await b.context().close();
  });
});

test.describe("Without a connection", () => {
  test("changes made offline are kept, shown as waiting, reopened offline, and sent when the connection returns", async ({
    browser,
  }) => {
    const a = await device(browser);
    const b = await device(browser);
    // let the service worker keep the app's files before the connection goes
    await a.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await reload(a);
    await a.context().setOffline(true);

    await quickAdd(a, "Made while offline");
    await expect(a.locator('button.tick[aria-label="Made while offline"]')).toBeVisible();
    // the banner says so, with how many changes wait, and offers a retry
    const bar = a.locator(".sync-bar");
    await expect(bar).toContainText("Offline", { timeout: 30_000 });
    await expect(bar).toContainText(/changes are kept and sent later|to send when back online/);
    await expect(bar.getByRole("button", { name: "Retry" })).toBeVisible();

    // the data is on this device: it is still there after the page is opened again, offline
    await a.waitForTimeout(2500); // the browser's copy of the database is saved shortly after a change
    await reload(a);
    await expect(a.locator('button.tick[aria-label="Made while offline"]')).toBeVisible();

    // the connection returns: the banner goes and the other device gets the task
    await a.context().setOffline(false);
    await expect(a.locator(".sync-bar")).toHaveCount(0, { timeout: 60_000 });
    await expect
      .poll(
        async () => {
          await reload(b);
          return b.locator('button.tick[aria-label="Made while offline"]').count();
        },
        { timeout: 60_000, intervals: [2000] },
      )
      .toBeGreaterThan(0);
    await a.context().close();
    await b.context().close();
  });
});

test.describe("Note links", () => {
  test("a note is read through its link by someone who is not signed in, until the link is turned off", async ({
    browser,
  }) => {
    const a = await device(browser);
    await a.goto("/#/notes");
    await a.getByRole("button", { name: "New note", exact: true }).click();
    await a.locator(".titleinput").fill("Shared by link");
    await a.waitForTimeout(900);
    await a.frameLocator("iframe.editor").locator(".ProseMirror").click();
    await a.keyboard.type("Readable by anyone with the address");
    await a.waitForTimeout(6000); // the note reaches the server

    await a.getByRole("button", { name: "More" }).click();
    await a.getByRole("button", { name: "Share", exact: true }).click();
    await a.getByRole("button", { name: "Create a link" }).click();
    const address = await a.getByRole("textbox", { name: "Link" }).inputValue();
    expect(address).toContain("#/s/");

    // a visitor with no account opens it
    const visitor = await (await browser.newContext({ locale: "en-US" })).newPage();
    // (the page shows what the server had when it opened, and on a slow machine the text can still be on
    // its way: open it again until it is there)
    await expect(async () => {
      await visitor.goto(address);
      await visitor.reload();
      await expect(visitor.getByRole("heading", { name: "Shared by link" })).toBeVisible();
      await expect(visitor.getByText("Readable by anyone with the address")).toBeVisible({
        timeout: 3000,
      });
    }).toPass({ timeout: 45_000 });
    await expect(visitor.getByText("Read only")).toBeVisible();
    await expect(visitor.locator("nav.nav")).toHaveCount(0); // nothing of the app around it
    await expect(visitor.locator("iframe")).toHaveCount(0);
    const axe = await new AxeBuilder({ page: visitor })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    // the owner turns it off: the same address stops working
    await a.getByRole("button", { name: "Turn off the link" }).click();
    await expect(a.getByText("The link no longer works")).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByText("This link does not work")).toBeVisible();
    await visitor.context().close();
    await a.context().close();
  });

  test("an address that never existed says so", async ({ page }) => {
    await page.goto(`/#/s/${"A".repeat(43)}`);
    await expect(page.getByText("This link does not work")).toBeVisible();
  });
});

test.describe("Error reports", () => {
  test("a signed-in person can send the report to the server", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("nav.nav")).toBeVisible();
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("e2e error for the report");
      }, 0);
    });
    await page.goto("/#/settings");
    await expect(page.getByText("1 recent errors")).toBeVisible();
    await page.getByRole("button", { name: "Send report to the developer" }).click();
    await expect(page.getByText("Report sent")).toBeVisible();
  });
});

test.describe("Teams and comments", () => {
  test("a team is created, an invitation made, and the team deleted", async ({ page }) => {
    await signIn(page);
    await expect(page.locator("nav.nav")).toBeVisible();
    await page.goto("/#/teams");
    await page.getByPlaceholder("Team name").fill("E2E team");
    await page.locator("form.add").first().getByRole("button", { name: "Create" }).click();
    await page.locator("a.link-row", { hasText: "E2E team" }).click();
    await page.getByRole("button", { name: "Invite someone" }).click();
    await expect(page.locator(".banner input")).toHaveValue(/^ni_/);
    await page.getByRole("button", { name: "Delete team" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("a.link-row", { hasText: "E2E team" })).toHaveCount(0);
  });

  test("a comment is added to a note that has reached the server, and removed", async ({
    page,
  }) => {
    await signIn(page);
    await expect(page.locator("nav.nav")).toBeVisible();
    await page.goto("/#/notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    await page.locator(".titleinput").fill("Comment target");
    await page.waitForTimeout(900);
    await page.frameLocator("iframe.editor").locator(".ProseMirror").click();
    await page.keyboard.type("text so the note syncs");
    await page.waitForTimeout(6000);
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Comments" }).click();
    await page.getByPlaceholder("Write a comment…").fill("A comment from the e2e run");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("A comment from the e2e run")).toBeVisible();
    await page.getByRole("button", { name: "Remove" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Continue" }).last().click();
    await expect(page.getByText("Comment removed")).toBeVisible();
  });
});
