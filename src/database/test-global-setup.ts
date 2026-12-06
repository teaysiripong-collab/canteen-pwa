import { execFileSync } from "node:child_process";

/**
 * Brings the test database up to date and loads the demo data the integration tests build on.
 * DATABASE_URL here is already the test database (see vitest.integration.config.ts).
 */
export default function setup() {
  const env = { ...process.env, DOTENV_CONFIG_QUIET: "true" };
  for (const script of ["src/database/migrate.ts", "src/database/seed.ts"]) {
    execFileSync("npx", ["tsx", script], { env, stdio: ["ignore", "ignore", "inherit"] });
  }
}
