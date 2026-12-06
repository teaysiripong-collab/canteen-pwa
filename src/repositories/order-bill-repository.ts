import { and, asc, eq } from "drizzle-orm";
import { db } from "@/database/client";
import { items, locations, menus, suppliers, units } from "@/database/schema";
import { listMealPeriods } from "@/services/bom-service";
import { listOrderSlots } from "@/services/order-bill-service";
import { resolvePrices } from "@/services/price-list-service";

/** Everything the bill editor's pickers need, plus the list prices in force on the date. */
export async function getBillEditorOptions(organizationId: string, billDate: string) {
  const [locationRows, slots, menuRows, itemRows, unitRows, supplierRows, periods] = await Promise.all([
    db
      .select({ id: locations.id, code: locations.code, nameTh: locations.nameTh })
      .from(locations)
      .where(and(eq(locations.organizationId, organizationId), eq(locations.isActive, true)))
      .orderBy(asc(locations.code)),
    listOrderSlots(organizationId),
    db
      .select({ id: menus.id, code: menus.code, nameTh: menus.nameTh })
      .from(menus)
      .where(and(eq(menus.organizationId, organizationId), eq(menus.isActive, true)))
      .orderBy(asc(menus.nameTh)),
    db
      .select({
        id: items.id,
        code: items.code,
        nameTh: items.nameTh,
        purchaseUnitId: items.purchaseUnitId,
        preferredSupplierId: items.preferredSupplierId,
      })
      .from(items)
      .where(and(eq(items.organizationId, organizationId), eq(items.isActive, true)))
      .orderBy(asc(items.nameTh)),
    db
      // Inactive ones too, flagged: a saved line may still point at one, and the editor must
      // show what will really be saved rather than fall back to the first option.
      .select({ id: units.id, code: units.code, nameTh: units.nameTh, isActive: units.isActive })
      .from(units)
      .orderBy(asc(units.nameTh)),
    db
      .select({ id: suppliers.id, code: suppliers.code, nameTh: suppliers.nameTh, isActive: suppliers.isActive })
      .from(suppliers)
      .where(eq(suppliers.organizationId, organizationId))
      .orderBy(asc(suppliers.nameTh)),
    listMealPeriods(organizationId),
  ]);

  const priceMap = await resolvePrices(
    db,
    organizationId,
    billDate,
    itemRows.map((item) => item.id),
  );
  const listPrices: Record<string, { unitId: string; unitPrice: string }[]> = {};
  for (const [itemId, quotes] of priceMap) {
    listPrices[itemId] = quotes.map((quote) => ({ unitId: quote.unitId, unitPrice: quote.unitPrice }));
  }

  return {
    locations: locationRows,
    slots,
    menus: menuRows,
    items: itemRows,
    units: unitRows,
    suppliers: supplierRows,
    periods: periods.map((period) => ({ id: period.id, nameTh: period.nameTh })),
    listPrices,
  };
}

export type BillEditorOptions = Awaited<ReturnType<typeof getBillEditorOptions>>;
