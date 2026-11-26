/**
 * End-to-end tests of the web version in a real browser (Playwright).
 *
 * Two projects:
 *   local  the app built without the sign-in gate (WEB_PREVIEW), no server: everything that lives in
 *          the browser (checklist, calendar, notes, search, focus, backup).
 *   live   the real build against the real Go server and a throwaway database: sign-in, two browsers
 *          that sync, sign-out. Only when E2E_LIVE=1 (scripts/web-e2e.mjs sets everything up).
 *
 * Run it with `pnpm e2e:web`. Set E2E_CHANNEL=msedge (or chrome) to use an installed browser instead of
 * Playwright's own (`npx playwright install chromium`).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const LOCAL_PORT = 5197;
const LIVE_PORT = 5198;
const live = process.env.E2E_LIVE === "1";

const serve = (port: number, folder: string) => ({
  command: `node scripts/serve-web.mjs ${port} ${folder}`,
  cwd: root,
  url: `http://localhost:${port}/`,
  reuseExistingServer: !process.env.CI,
  timeout: 30_000,
});

export default defineConfig({
  testDir: here,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 3,
  reporter: [["list"]],
  outputDir: join(root, "test-results"),
  use: {
    channel: process.env.E2E_CHANNEL || undefined,
    locale: "en-US",
    timezoneId: "Asia/Ho_Chi_Minh",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "local",
      testMatch: "local/**/*.spec.ts",
      use: { baseURL: `http://localhost:${LOCAL_PORT}` },
    },
    ...(live
      ? [
          {
            name: "live",
            testMatch: "live/**/*.spec.ts",
            fullyParallel: false,
            use: { baseURL: `http://localhost:${LIVE_PORT}` },
          },
        ]
      : []),
  ],
  webServer: [
    serve(LOCAL_PORT, "apps/web/dist-e2e-local"),
    ...(live ? [serve(LIVE_PORT, "apps/web/dist-e2e-live")] : []),
  ],
});
