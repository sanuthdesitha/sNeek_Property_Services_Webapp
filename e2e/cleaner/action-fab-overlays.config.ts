import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "action-fab-overlays.spec.ts",
  workers: 1,
  outputDir: "../../test-results/action-fab-overlays",
  use: { browserName: "chromium" },
});
