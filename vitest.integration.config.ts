import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";

config({ path: ".env.local" });
config({ path: ".env" });

/**
 * Integration tests write real rows, so they run against their own database, never the one the
 * app uses. TEST_DATABASE_URL must name a database whose name contains "test"; the run stops
 * otherwise, so a mistyped URL cannot fill development or production data with test fixtures.
 */
function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Integration tests need a separate database, e.g. postgres://canteen:canteen@127.0.0.1:5432/canteen_test",
    );
  }
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(name)) {
    throw new Error(`TEST_DATABASE_URL points at database "${name}"; its name must contain "test".`);
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL.");
  }
  return url;
}

const databaseUrl = testDatabaseUrl();
process.env.DATABASE_URL = databaseUrl;

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    env: { DATABASE_URL: databaseUrl },
    // Migrates and seeds the test database before the first test.
    globalSetup: ["./src/database/test-global-setup.ts"],
    // These tests share one database, so they must not run concurrently.
    fileParallelism: false,
    testTimeout: 20_000,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
