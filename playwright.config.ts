import { config } from "dotenv";
import { defineConfig, devices } from "@playwright/test";
import { testDatabaseUrl } from "./src/database/test-database-url";

config({ path: ".env.local" });
config({ path: ".env" });

// End-to-end tests drive a dev server pointed at the test database, never the app's own.
const databaseUrl = testDatabaseUrl();
process.env.DATABASE_URL = databaseUrl;
const port = Number(process.env.E2E_PORT ?? 3101);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  globalSetup: "./src/database/test-global-setup.ts",
  use: {
    baseURL: `http://localhost:${port}`,
    locale: "th-TH",
    trace: "off",
    // Set PLAYWRIGHT_CHROMIUM_PATH to use a Chromium that is already installed.
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
  webServer: {
    command: `npx next dev -p ${port}`,
    url: `http://localhost:${port}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { DATABASE_URL: databaseUrl, ALLOW_DEV_AUTH: "true", NEXT_TELEMETRY_DISABLED: "1" },
  },
});
