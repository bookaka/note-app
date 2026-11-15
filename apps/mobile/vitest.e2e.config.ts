import { defineConfig } from "vitest/config";

// The sync end-to-end suite: run by scripts/sync-e2e.mjs against a real server (never by pnpm test).
export default defineConfig({
  test: {
    include: ["apps/mobile/src/sync/e2e/**/*.e2e.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    silent: false, // the suite prints its timings (R2.AC1)
  },
});
