import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./src/database/test-database-url";

config({ path: ".env.local" });
config({ path: ".env" });

// Integration tests write real rows, so they never run against the database the app uses.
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
