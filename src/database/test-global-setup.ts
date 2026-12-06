import { execFileSync } from "node:child_process";
import postgres from "postgres";

/**
 * Brings the test database up to date and loads the demo data the integration tests build on.
 * DATABASE_URL here is already the test database (see vitest.integration.config.ts).
 */
export default async function setup() {
  // The audit log refuses UPDATE/DELETE (migration 0011) unless this database-level setting is
  // on. Tests delete the rows they created, so the test database — and only it — turns it on.
  // The config file has already refused any database whose name lacks "test".
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    const [row] = await sql<{ name: string }[]>`select current_database() as name`;
    const name = row?.name ?? "";
    if (!/test/i.test(name)) throw new Error(`Refusing to enable audit purge on "${name}"`);
    await sql.unsafe(`alter database "${name.replace(/"/g, '""')}" set canteen.allow_audit_purge = 'on'`);
  } finally {
    await sql.end();
  }

  const env = { ...process.env, DOTENV_CONFIG_QUIET: "true" };
  for (const script of ["src/database/migrate.ts", "src/database/seed.ts"]) {
    execFileSync("npx", ["tsx", script], { env, stdio: ["ignore", "ignore", "inherit"] });
  }
}
