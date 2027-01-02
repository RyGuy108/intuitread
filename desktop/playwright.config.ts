import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  // On GitHub's Windows machines the library took up to 33 seconds to start, of 162 times.
  timeout: 240_000,
  globalTimeout: 20 * 60_000,
  expect: { timeout: 60_000 },
  // Each test opens the app, and one app at a time has the address its pages are kept by.
  workers: 1,
  reporter: [["list"]],
  outputDir: "test-results",
});
