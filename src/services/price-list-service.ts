import { and, asc, count, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { db, type DbExecutor } from "@/database/client";
import { items, priceListItems, priceLists, units, users } from "@/database/schema";
import { requirePermission } from "@/lib/auth/session";
import type { PriceQuote } from "@/lib/bill/checks";
import { AppError } from "@/lib/errors";
import { PERMISSIONS } from "@/lib/permissions";
import { toNumericString } from "@/lib/quantity";
import type { PriceListInput } from "@/schemas/order-bill";
import { writeAuditLog } from "./audit-service";

/**
 * Saves a price list. Lists are append-only: there is no update. A wrong price is fixed by a
 * newer list, which leaves the old figures — and every bill priced from them — intact.
 */
export async function createPriceList(input: PriceListInput) {
  const user = await requirePermission(PERMISSIONS.PRICE_LIST_MANAGE);

  return db.transaction(async (tx) => {
    const itemIds = [...new Set(input.lines.map((line) => line.itemId))];
    const known = await tx
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.organizationId, user.organizationId), inArray(items.id, itemIds)));
    if (known.length !== itemIds.length) {
      throw new AppError("NOT_FOUND", "มีวัตถุดิบในรายการราคาที่ไม่พบในระบบ");
    }

    const unitIds = [...new Set(input.lines.map((line) => line.unitId))];
    const knownUnits = await tx.select({ id: units.id }).from(units).where(inArray(units.id, unitIds));
    if (knownUnits.length !== unitIds.length) {
      throw new AppError("NOT_FOUND", "มีหน่วยนับในรายการราคาที่ไม่พบในระบบ");
    }

    const [list] = await tx
      .insert(priceLists)
      .values({
        organizationId: user.organizationId,
        nameTh: input.nameTh,
        effectiveFrom: input.effectiveFrom,
        sourceFileName: input.sourceFileName ?? null,
        note: input.note ?? null,
        createdBy: user.id,
      })
      .returning();

    // Chunked so a 5,000-row monthly file stays well under Postgres' parameter limit.
    for (let start = 0; start < input.lines.length; start += 500) {
      await tx.insert(priceListItems).values(
        input.lines.slice(start, start + 500).map((line) => ({
          priceListId: list!.id,
          itemId: line.itemId,
          unitId: line.unitId,
          unitPrice: toNumericString(line.unitPrice),
          sourceName: line.sourceName ?? null,
          sourceRow: line.sourceRow ?? null,
        })),
      );
    }

    await writeAuditLog(tx, {
      organizationId: user.organizationId,
      userId: user.id,
      action: "CREATE",
      entityType: "price_list",
      entityId: list!.id,
      afterData: {
        nameTh: input.nameTh,
        effectiveFrom: input.effectiveFrom,
        sourceFileName: input.sourceFileName ?? null,
        lines: input.lines.length,
      },
    });

    return { priceListId: list!.id, lineCount: input.lines.length };
  });
}

/**
 * The price for each (item, unit) in force on a date: the quote from the most recent list
 * effective on or before that date. An item left out of this month's file keeps last month's
 * price rather than having none — the file is often partial.
 */
export async function resolvePrices(
  executor: DbExecutor,
  organizationId: string,
  onDate: string,
  itemIds: readonly string[],
): Promise<Map<string, PriceQuote[]>> {
  const result = new Map<string, PriceQuote[]>();
  if (itemIds.length === 0) return result;

  const rows = await executor
    .selectDistinctOn([priceListItems.itemId, priceListItems.unitId], {
      itemId: priceListItems.itemId,
      unitId: priceListItems.unitId,
      unitName: units.nameTh,
      unitPrice: priceListItems.unitPrice,
    })
    .from(priceListItems)
    .innerJoin(priceLists, eq(priceLists.id, priceListItems.priceListId))
    .innerJoin(units, eq(units.id, priceListItems.unitId))
    .where(
      and(
        eq(priceLists.organizationId, organizationId),
        lte(priceLists.effectiveFrom, onDate),
        inArray(priceListItems.itemId, [...itemIds]),
      ),
    )
    .orderBy(
      priceListItems.itemId,
      priceListItems.unitId,
      desc(priceLists.effectiveFrom),
      desc(priceLists.createdAt),
    );

  for (const row of rows) {
    const quotes = result.get(row.itemId) ?? [];
    quotes.push({ unitId: row.unitId, unitName: row.unitName, unitPrice: row.unitPrice });
    result.set(row.itemId, quotes);
  }
  return result;
}

export async function listPriceLists(organizationId: string) {
  return db
    .select({
      id: priceLists.id,
      nameTh: priceLists.nameTh,
      effectiveFrom: priceLists.effectiveFrom,
      sourceFileName: priceLists.sourceFileName,
      createdAt: priceLists.createdAt,
      createdByName: users.fullName,
      lineCount: count(priceListItems.id),
    })
    .from(priceLists)
    .leftJoin(priceListItems, eq(priceListItems.priceListId, priceLists.id))
    .leftJoin(users, eq(users.id, priceLists.createdBy))
    .where(eq(priceLists.organizationId, organizationId))
    .groupBy(priceLists.id, users.fullName)
    .orderBy(desc(priceLists.effectiveFrom), desc(priceLists.createdAt));
}

export async function getPriceList(organizationId: string, priceListId: string) {
  const [list] = await db
    .select()
    .from(priceLists)
    .where(and(eq(priceLists.id, priceListId), eq(priceLists.organizationId, organizationId)))
    .limit(1);
  if (!list) return null;

  const lines = await db
    .select({
      id: priceListItems.id,
      itemCode: items.code,
      itemName: items.nameTh,
      unitName: units.nameTh,
      unitPrice: priceListItems.unitPrice,
      sourceName: priceListItems.sourceName,
      sourceRow: priceListItems.sourceRow,
    })
    .from(priceListItems)
    .innerJoin(items, eq(items.id, priceListItems.itemId))
    .innerJoin(units, eq(units.id, priceListItems.unitId))
    .where(eq(priceListItems.priceListId, priceListId))
    .orderBy(asc(sql`coalesce(${priceListItems.sourceRow}, 0)`), asc(items.nameTh));

  return { ...list, lines };
}
