/**
 * The database integration and end-to-end tests may write to. It must be configured separately
 * (TEST_DATABASE_URL) and have "test" in its name, so a mistyped URL cannot fill development or
 * production data with test fixtures. (The test runners then point DATABASE_URL at it, which is
 * why the two are not compared here.)
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Tests need a separate database, e.g. postgres://canteen:canteen@127.0.0.1:5432/canteen_test",
    );
  }
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!/test/i.test(name)) {
    throw new Error(`TEST_DATABASE_URL points at database "${name}"; its name must contain "test".`);
  }
  return url;
}
