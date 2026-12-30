import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  globalTimeout: 12 * 60_000,
  expect: { timeout: 20_000 },
  // Each test opens the app, and one app at a time has the address its pages are kept by.
  workers: 1,
  reporter: [["list"]],
  outputDir: "test-results",
});
