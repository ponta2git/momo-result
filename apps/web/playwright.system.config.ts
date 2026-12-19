import { defineConfig, devices } from "@playwright/test";

if (!process.env["MOMO_E2E_METADATA"] || !process.env["PLAYWRIGHT_BASE_URL"])
  throw new Error("Use the isolated system E2E runner.");

const suite = process.env["MOMO_E2E_MEMORY"] === "1" ? "memory" : "system";

export default defineConfig({
  testDir: `./e2e/${suite}`,
  outputDir: `test-results-${suite}`,
  fullyParallel: false,
  // Background recovery pauses this suite's shared Worker.
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env["CI"]
    ? [["github"], ["html", { open: "never", outputFolder: `playwright-${suite}-report` }]]
    : "list",
  use: {
    baseURL: process.env["PLAYWRIGHT_BASE_URL"],
    screenshot: "only-on-failure",
    // Session cookies and CSRF responses must not enter uploaded browser traces.
    trace: "off",
  },
  projects: [{ name: `${suite}-chromium`, use: { ...devices["Desktop Chrome"] } }],
});
