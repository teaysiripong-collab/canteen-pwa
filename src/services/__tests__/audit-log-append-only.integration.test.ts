import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/database/client";

/** Runs `body` with the test database's purge allowance switched off, then rolls back. */
async function asRealDatabase(body: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>) {
  const rollback = new Error("rollback");
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`set local canteen.allow_audit_purge = 'off'`);
      await body(tx);
      throw rollback;
    })
    .catch((error) => {
      if (error !== rollback) throw error;
    });
}

async function anyAuditRow(tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) {
  const rows = await tx.execute<{ id: string }>(sql`select id from audit_logs where user_id is not null limit 1`);
  const id = rows[0]?.id;
  if (!id) throw new Error("seeded database has no audit rows");
  return id;
}

describe("audit_logs is append-only", () => {
  it("refuses UPDATE, DELETE and TRUNCATE", async () => {
    for (const statement of [
      (id: string) => sql`update audit_logs set action = 'DELETE' where id = ${id}`,
      (id: string) => sql`delete from audit_logs where id = ${id}`,
      () => sql`truncate audit_logs`,
    ]) {
      await asRealDatabase(async (tx) => {
        const id = await anyAuditRow(tx);
        await tx.execute(sql`savepoint attempt`);
        await expect(tx.execute(statement(id))).rejects.toThrow();
        await tx.execute(sql`rollback to savepoint attempt`);
      });
    }
  });

  it("still lets a deleted user's rows lose their user_id (FK ON DELETE SET NULL)", async () => {
    await asRealDatabase(async (tx) => {
      const id = await anyAuditRow(tx);
      await expect(tx.execute(sql`update audit_logs set user_id = null where id = ${id}`)).resolves.toBeDefined();
    });
  });
});
