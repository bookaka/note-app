import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "apps/web/dist-e2e-*/**",
      "apps/web/dist-preview/**",
      "assets/brand/tools/**",
      "test-results/**",
      "playwright-report/**",
      "**/build/**",
      "**/.expo/**",
      "**/android/**",
      "**/ios/**",
      "docs/**",
      "apps/mobile/src/editor-html.generated.ts",
      "packages/shared/src/api.generated.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Node scripts and config files.
    files: ["scripts/**", "*.config.*", "apps/mobile/src/test-support/**", "apps/mobile/e2e/**"],
    languageOptions: { globals: globals.node },
  },
  {
    // The web version's service worker.
    files: ["apps/web/public/sw.js"],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    // CommonJS files that Metro loads (the bundler config and its shim).
    files: [
      "apps/mobile/shims/*.js",
      "apps/mobile/metro.config.js",
      "apps/mobile/targets/*/expo-target.config.js",
    ],
    languageOptions: { sourceType: "commonjs", globals: globals.node },
  },
  {
    rules: {
      // No silent catch blocks (PROJECT.md conventions).
      "no-empty": ["error", { allowEmptyCatch: false }],
    },
  },
);
