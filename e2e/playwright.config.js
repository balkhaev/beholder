import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  // The tests exercise one real, seeded shop and share its mutable inventory.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: process.env.BASE_URL || "http://localhost:8080",
    browserName: "chromium",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    trace: "retain-on-failure",
  },
});
