import { defineConfig, devices } from "@playwright/test";

// E2E runs against the compose stack (make e2e): api serves the built SPA at
// http://localhost:8000. Desktop and 375px mobile are first-class projects.

const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:8000";

export default defineConfig({
  testDir: "./tests",
  // The first account on a fresh DB becomes the superuser; the admin that
  // many specs log in as must be that account (see global-setup.ts).
  globalSetup: "./global-setup",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1, // shared compose DB: tests arrange state via API, run serially
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile",
      use: {
        ...devices["iPhone SE"], // 375px viewport per plan §9
        browserName: "chromium", // device descriptor defaults to webkit
      },
    },
  ],
});
