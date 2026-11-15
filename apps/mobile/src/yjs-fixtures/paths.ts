import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Where the exported fixtures live (shared by the exporter, its test and the Go tests). */
export const FIXTURE_DIR = join(
  here,
  "..",
  "..",
  "..",
  "..",
  "docs",
  "vibebuild",
  "p3a-api",
  "p1-reference",
  "fixtures",
);
