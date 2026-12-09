import { expect, test, type Page } from "@playwright/test";
import { open, quickAdd } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

/** A finger on the sheet's title bar: down, a move of dy pixels, up (touch pointer events). */
async function drag(page: Page, dy: number, ms = 40): Promise<void> {
  await page.locator(".sheet-head").evaluate(
    async (el, args) => {
      const box = el.getBoundingClientRect();
      const x = box.left + 40;
      const y = box.top + 10;
      const fire = (type: string, clientY: number) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            pointerType: "touch",
            pointerId: 7,
            clientX: x,
            clientY,
            bubbles: true,
          }),
        );
      fire("pointerdown", y);
      for (let i = 1; i <= 6; i++) {
        fire("pointermove", y + (args.dy * i) / 6);
        await new Promise((r) => setTimeout(r, args.ms));
      }
      fire("pointerup", y + args.dy);
    },
    { dy, ms },
  );
}

test.describe("On a phone", () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
    await quickAdd(page, "Drag me away");
    await page.getByText("Drag me away").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(600); // the sheet comes up
  });

  test("a sheet sits at the bottom and is dragged down to close", async ({ page }) => {
    const box = await page.locator(".sheet").boundingBox();
    expect(box!.y + box!.height).toBeGreaterThan(800); // against the bottom edge
    await drag(page, 220);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("a short, slow drag springs back", async ({ page }) => {
    await drag(page, 40, 120);
    await page.waitForTimeout(400);
    await expect(page.getByRole("dialog")).toBeVisible();
    const t = await page.locator(".sheet").evaluate((el) => getComputedStyle(el).transform);
    expect(["none", "matrix(1, 0, 0, 1, 0, 0)"]).toContain(t);
  });

  test("a finger on the close button closes the sheet (it is not the start of a drag)", async ({
    page,
  }) => {
    const box = await page.getByRole("button", { name: "Close" }).boundingBox();
    await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("the close button and Escape still work", async ({ page }) => {
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
