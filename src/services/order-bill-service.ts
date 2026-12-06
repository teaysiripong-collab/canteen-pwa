import { and, asc, desc, eq, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { db, type DbExecutor } from "@/database/client";
import {
  items,
  locations,
  mealPeriods,
  menus,
  orderBillLineQuantities,
  orderBillLines,
  orderBills,
  orderSlots,
  recipeItems,
  recipeVersions,
  recipes,
  supplierItems,
  suppliers,
  units,
  users,
} from "@/database/schema";
import { requirePermission, type SessionUser } from "@/lib/auth/session";
import {
  checkBill,
  hasBlockingFindings,
  type CheckFinding,
  type CheckLine,
  type PreviousLine,
} from "@/lib/bill/checks";
import { buildVendorSheet, type PackRule } from "@/lib/bill/vendor-sheet";
import {
  formatPeriodQuantities,
  parsePeriodQuantities,
  PERIOD_QUANTITY_ERROR_MESSAGES_TH,
} from "@/lib/bom/period-quantity";
import { AppError, isUniqueViolation } from "@/lib/errors";
import { PERMISSIONS } from "@/lib/permissions";
import { compareQty, mulQty, sumQty, toNumericString } from "@/lib/quantity";
import type { CopyOrderBillInput, OrderBillInput, OrderBillStatus } from "@/schemas/order-bill";
import { writeAuditLog } from "./audit-service";
import { listMealPeriods } from "./bom-service";
import { resolvePrices } from "./price-list-service";
import { getSetting } from "./settings-service";

// ---------------------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------------------

export async function listOrderSlots(organizationId: string, executor: DbExecutor = db) {
  return executor
    .select({ id: orderSlots.id, code: orderSlots.code, nameTh: orderSlots.nameTh })
    .from(orderSlots)
    .where(and(eq(orderSlots.organizationId, organizationId), eq(orderSlots.isActive, true)))
    .orderBy(asc(orderSlots.sortOrder), asc(orderSlots.code));
}

const DUPLICATE_BILL = () =>
  new AppError("CONFLICT", "มีบิลของอาคาร วันที่ และช่วงเวลานี้อยู่แล้ว — เปิดบิลเดิมแทนการสร้างใหม่");

const STALE_VERSION = () =>
  new AppError(
    "CONFLICT",
    "บิลนี้ถูกแก้ไขโดยผู้ใช้อื่นหลังจากที่คุณเปิดหน้านี้ กรุณาโหลดหน้าใหม่แล้วตรวจสอบอีกครั้ง — ข้อมูลของคุณยังไม่ถูกบันทึก",
  );

async function assertHeader(
  executor: DbExecutor,
  organizationId: string,
  header: { locationId: string; slotId: string },
) {
  const [location] = await executor
    .select({ id: locations.id, isActive: locations.isActive })
    .from(locations)
    .where(and(eq(locations.id, header.locationId), eq(locations.organizationId, organizationId)))
    .limit(1);
  if (!location) throw new AppError("NOT_FOUND", "ไม่พบอาคาร/สถานที่");
  if (!location.isActive) throw new AppError("VALIDATION", "สถานที่นี้ถูกปิดใช้งานแล้ว");

  const [slot] = await executor
    .select({ id: orderSlots.id, isActive: orderSlots.isActive })
    .from(orderSlots)
    .where(and(eq(orderSlots.id, header.slotId), eq(orderSlots.organizationId, organizationId)))
    .limit(1);
  if (!slot) throw new AppError("NOT_FOUND", "ไม่พบช่วงเวลา");
  if (!slot.isActive) throw new AppError("VALIDATION", "ช่วงเวลานี้ถูกปิดใช้งานแล้ว");
}

async function loadBill(executor: DbExecutor, organizationId: string, billId: string) {
  const [bill] = await executor
    .select()
    .from(orderBills)
    .where(and(eq(orderBills.id, billId), eq(orderBills.organizationId, organizationId)))
    .limit(1);
  if (!bill) throw new AppError("NOT_FOUND", "ไม่พบบิล");
  return bill;
}

// ---------------------------------------------------------------------------------------
// Writing lines
// ---------------------------------------------------------------------------------------

type LineSnapshot = {
  menu: string | null;
  item: string;
  qty: string;
  unit: string;
  price: string | null;
};

/**
 * Validates every reference on the lines against this organization, parses "30+20", resolves
 * prices, and replaces the bill's lines. Any bad line throws before anything is written, and
 * the caller's transaction rolls the whole save back — a bill is never half-saved.
 */
async function writeLines(
  tx: DbExecutor,
  organizationId: string,
  billId: string,
  billDate: string,
  lines: OrderBillInput["lines"],
): Promise<LineSnapshot[]> {
  const periods = await listMealPeriods(organizationId, tx);
  if (periods.length === 0) throw new AppError("VALIDATION", "ยังไม่ได้ตั้งค่ามื้อ (เช้า/ดึก)");

  const itemIds = [...new Set(lines.map((line) => line.itemId))];
  const menuIds = [...new Set(lines.map((line) => line.menuId).filter((id): id is string => !!id))];
  const supplierIds = [
    ...new Set(lines.map((line) => line.supplierId).filter((id): id is string => !!id)),
  ];
  const unitIds = [...new Set(lines.map((line) => line.unitId))];

  const [itemRows, menuRows, supplierRows, unitRows] = await Promise.all([
    itemIds.length
      ? tx
          .select({ id: items.id, nameTh: items.nameTh, isActive: items.isActive })
          .from(items)
          .where(and(eq(items.organizationId, organizationId), inArray(items.id, itemIds)))
      : [],
    menuIds.length
      ? tx
          .select({ id: menus.id, nameTh: menus.nameTh })
          .from(menus)
          .where(and(eq(menus.organizationId, organizationId), inArray(menus.id, menuIds)))
      : [],
    supplierIds.length
      ? tx
          .select({ id: suppliers.id })
          .from(suppliers)
          .where(and(eq(suppliers.organizationId, organizationId), inArray(suppliers.id, supplierIds)))
      : [],
    unitIds.length
      ? tx.select({ id: units.id, nameTh: units.nameTh }).from(units).where(inArray(units.id, unitIds))
      : [],
  ]);

  const itemById = new Map(itemRows.map((row) => [row.id, row]));
  const menuById = new Map(menuRows.map((row) => [row.id, row]));
  const unitById = new Map(unitRows.map((row) => [row.id, row]));
  const supplierSet = new Set(supplierRows.map((row) => row.id));

  const prices = await resolvePrices(tx, organizationId, billDate, itemIds);

  type Prepared = {
    values: typeof orderBillLines.$inferInsert;
    quantities: string[];
    snapshot: LineSnapshot;
  };
  const prepared: Prepared[] = [];

  lines.forEach((line, index) => {
    const position = `รายการที่ ${index + 1}`;
    const item = itemById.get(line.itemId);
    if (!item) throw new AppError("NOT_FOUND", `${position}: ไม่พบวัตถุดิบ`);
    if (!item.isActive) {
      throw new AppError("VALIDATION", `${position}: "${item.nameTh}" ถูกปิดใช้งานแล้ว`);
    }
    if (line.menuId && !menuById.has(line.menuId)) {
      throw new AppError("NOT_FOUND", `${position}: ไม่พบเมนู`);
    }
    if (line.supplierId && !supplierSet.has(line.supplierId)) {
      throw new AppError("NOT_FOUND", `${position}: ไม่พบผู้ขาย`);
    }
    const unit = unitById.get(line.unitId);
    if (!unit) throw new AppError("NOT_FOUND", `${position}: ไม่พบหน่วยนับ`);

    const parsed = parsePeriodQuantities(line.quantities, periods.length);
    if (!parsed.ok) {
      throw new AppError(
        "VALIDATION",
        `${position} (${item.nameTh}): ${PERIOD_QUANTITY_ERROR_MESSAGES_TH[parsed.error]}`,
      );
    }

    const listPrice =
      prices.get(line.itemId)?.find((quote) => quote.unitId === line.unitId)?.unitPrice ?? null;
    const typedPrice = line.unitPrice === undefined ? null : toNumericString(line.unitPrice);
    const unitPrice = typedPrice ?? listPrice;
    const priceOverridden =
      typedPrice !== null && (listPrice === null || compareQty(typedPrice, listPrice) !== 0);

    prepared.push({
      values: {
        billId,
        menuId: line.menuId,
        itemId: line.itemId,
        unitId: line.unitId,
        supplierId: line.supplierId,
        totalQty: parsed.data.total,
        unitPrice,
        priceOverridden,
        deliveryNote: line.deliveryNote ?? null,
        deliverPreviousDay: line.deliverPreviousDay,
        sortOrder: index,
      },
      quantities: parsed.data.values,
      snapshot: {
        menu: line.menuId ? (menuById.get(line.menuId)?.nameTh ?? null) : null,
        item: item.nameTh,
        qty: formatPeriodQuantities(parsed.data.values),
        unit: unit.nameTh,
        price: unitPrice,
      },
    });
  });

  await tx.delete(orderBillLines).where(eq(orderBillLines.billId, billId));

  for (const entry of prepared) {
    const [inserted] = await tx.insert(orderBillLines).values(entry.values).returning({ id: orderBillLines.id });
    await tx.insert(orderBillLineQuantities).values(
      periods.map((period, index) => ({
        lineId: inserted!.id,
        mealPeriodId: period.id,
        quantity: entry.quantities[index] ?? "0",
      })),
    );
  }

  return prepared.map((entry) => entry.snapshot);
}

async function currentLineSnapshot(executor: DbExecutor, billId: string): Promise<LineSnapshot[]> {
  const detail = await loadLines(executor, billId);
  return detail.map((line) => ({
    menu: line.menuName,
    item: line.itemName,
    qty: line.quantitiesText,
    unit: line.unitName,
    price: line.unitPrice,
  }));
}

// ---------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------

export async function createOrderBill(input: OrderBillInput) {
  const user = await requirePermission(PERMISSIONS.BILL_MANAGE);

  try {
    return await db.transaction(async (tx) => {
      await assertHeader(tx, user.organizationId, input);

      const [bill] = await tx
        .insert(orderBills)
        .values({
          organizationId: user.organizationId,
          locationId: input.locationId,
          billDate: input.billDate,
          slotId: input.slotId,
          note: input.note ?? null,
          createdBy: user.id,
          updatedBy: user.id,
        })
        .returning();

      const snapshot = await writeLines(tx, user.organizationId, bill!.id, input.billDate, input.lines);

      await writeAuditLog(tx, {
        organizationId: user.organizationId,
        userId: user.id,
        action: "CREATE",
        entityType: "order_bill",
        entityId: bill!.id,
        afterData: { billDate: input.billDate, slotId: input.slotId, lines: snapshot },
      });

      return { billId: bill!.id, version: bill!.version };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw DUPLICATE_BILL();
    throw error;
  }
}

/**
 * Saves a draft. `expectedVersion` is the version the editor loaded; the update only applies
 * if nobody saved in between, so two people editing the same bill cannot overwrite each other.
 */
export async function updateOrderBill(billId: string, input: OrderBillInput, expectedVersion: number) {
  const user = await requirePermission(PERMISSIONS.BILL_MANAGE);

  try {
    return await db.transaction(async (tx) => {
      const bill = await loadBill(tx, user.organizationId, billId);
      if (bill.status !== "DRAFT") {
        throw new AppError("VALIDATION", "แก้ไขได้เฉพาะบิลที่เป็นร่าง — บิลที่ยืนยันแล้วต้องเปิดแก้ก่อน");
      }
      await assertHeader(tx, user.organizationId, input);

      const before = await currentLineSnapshot(tx, billId);

      // The compare-and-set is the lock: it matches no row when the version moved on.
      const [updated] = await tx
        .update(orderBills)
        .set({
          locationId: input.locationId,
          billDate: input.billDate,
          slotId: input.slotId,
          note: input.note ?? null,
          version: sql`${orderBills.version} + 1`,
          updatedBy: user.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(orderBills.id, billId),
            eq(orderBills.version, expectedVersion),
            eq(orderBills.status, "DRAFT"),
          ),
        )
        .returning({ version: orderBills.version });
      if (!updated) throw STALE_VERSION();

      const after = await writeLines(tx, user.organizationId, billId, input.billDate, input.lines);

      await writeAuditLog(tx, {
        organizationId: user.organizationId,
        userId: user.id,
        action: "UPDATE",
        entityType: "order_bill",
        entityId: billId,
        beforeData: {
          version: expectedVersion,
          billDate: bill.billDate,
          slotId: bill.slotId,
          locationId: bill.locationId,
          lines: before,
        },
        afterData: {
          version: updated.version,
          billDate: input.billDate,
          slotId: input.slotId,
          locationId: input.locationId,
          lines: after,
        },
      });

      return { billId, version: updated.version };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw DUPLICATE_BILL();
    throw error;
  }
}

/**
 * Confirms a bill after running every check. Errors block; warnings were shown on screen and
 * the person confirming has seen them. Prices already sit on the lines, so confirming freezes
 * them — a newer price list cannot change what this bill cost.
 */
export async function confirmOrderBill(billId: string, expectedVersion: number) {
  const user = await requirePermission(PERMISSIONS.BILL_CONFIRM);

  return db.transaction(async (tx) => {
    const bill = await loadBill(tx, user.organizationId, billId);
    if (bill.status !== "DRAFT") throw new AppError("VALIDATION", "บิลนี้ไม่ได้อยู่ในสถานะร่าง");

    const findings = await runChecks(tx, user.organizationId, bill);
    const errors = findings.filter((finding) => finding.severity === "ERROR");
    if (errors.length > 0) {
      throw new AppError(
        "VALIDATION",
        `ยืนยันบิลไม่ได้ — ต้องแก้ ${errors.length} จุดก่อน: ${errors
          .slice(0, 3)
          .map((finding) => finding.message)
          .join(" / ")}${errors.length > 3 ? " …" : ""}`,
      );
    }

    const [updated] = await tx
      .update(orderBills)
      .set({
        status: "CONFIRMED",
        version: sql`${orderBills.version} + 1`,
        confirmedBy: user.id,
        confirmedAt: new Date(),
        updatedBy: user.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orderBills.id, billId),
          eq(orderBills.version, expectedVersion),
          eq(orderBills.status, "DRAFT"),
        ),
      )
      .returning({ version: orderBills.version });
    if (!updated) throw STALE_VERSION();

    const lines = await loadLines(tx, billId);
    await writeAuditLog(tx, {
      organizationId: user.organizationId,
      userId: user.id,
      action: "CONFIRM",
      entityType: "order_bill",
      entityId: billId,
      beforeData: { status: "DRAFT", version: expectedVersion },
      afterData: {
        status: "CONFIRMED",
        version: updated.version,
        total: sumQty(lines.map((line) => line.amount ?? "0")),
        warnings: findings.filter((finding) => finding.severity === "WARNING").length,
      },
    });

    return { billId, version: updated.version };
  });
}

/** Controlled rollback of a confirmation: needs the confirm permission and a reason. */
export async function reopenOrderBill(billId: string, reason: string) {
  const user = await requirePermission(PERMISSIONS.BILL_CONFIRM);

  return db.transaction(async (tx) => {
    const bill = await loadBill(tx, user.organizationId, billId);
    if (bill.status !== "CONFIRMED") throw new AppError("VALIDATION", "เปิดแก้ได้เฉพาะบิลที่ยืนยันแล้ว");

    const [updated] = await tx
      .update(orderBills)
      .set({
        status: "DRAFT",
        version: sql`${orderBills.version} + 1`,
        confirmedBy: null,
        confirmedAt: null,
        updatedBy: user.id,
        updatedAt: new Date(),
      })
      .where(and(eq(orderBills.id, billId), eq(orderBills.status, "CONFIRMED")))
      .returning({ version: orderBills.version });
    if (!updated) throw STALE_VERSION();

    await writeAuditLog(tx, {
      organizationId: user.organizationId,
      userId: user.id,
      action: "UPDATE",
      entityType: "order_bill",
      entityId: billId,
      beforeData: { status: "CONFIRMED", confirmedBy: bill.confirmedBy },
      afterData: { status: "DRAFT", version: updated.version },
      note: `เปิดแก้บิล: ${reason}`,
    });

    return { billId, version: updated.version };
  });
}

export async function cancelOrderBill(billId: string, reason: string) {
  const user = await requirePermission(PERMISSIONS.BILL_MANAGE);

  return db.transaction(async (tx) => {
    const bill = await loadBill(tx, user.organizationId, billId);
    if (bill.status === "CANCELLED") throw new AppError("VALIDATION", "บิลนี้ถูกยกเลิกไปแล้ว");
    // Cancelling a confirmed bill undoes a confirmation, so it needs the same right.
    if (bill.status === "CONFIRMED" && !user.permissions.includes(PERMISSIONS.BILL_CONFIRM)) {
      throw new AppError("FORBIDDEN", "ยกเลิกบิลที่ยืนยันแล้วต้องใช้สิทธิ์ยืนยันบิล");
    }

    const cancelled = await tx
      .update(orderBills)
      .set({
        status: "CANCELLED",
        version: sql`${orderBills.version} + 1`,
        cancelledBy: user.id,
        cancelledAt: new Date(),
        cancelReason: reason,
        updatedBy: user.id,
        updatedAt: new Date(),
      })
      // Only the bill as it was read: if someone confirmed it meanwhile, the permission check
      // above was made against the wrong status, so this must not go through.
      .where(and(eq(orderBills.id, billId), eq(orderBills.version, bill.version), eq(orderBills.status, bill.status)))
      .returning({ id: orderBills.id });
    if (cancelled.length === 0) throw STALE_VERSION();

    await writeAuditLog(tx, {
      organizationId: user.organizationId,
      userId: user.id,
      action: "CANCEL",
      entityType: "order_bill",
      entityId: billId,
      beforeData: { status: bill.status },
      afterData: { status: "CANCELLED" },
      note: reason,
    });

    return { billId };
  });
}

/**
 * Starts a new draft from an earlier bill — the usual way a week is written: last week's
 * checked bill for the same window is the best starting point. Prices are re-read from the
 * list in force on the new date; a line the list does not cover keeps the old price and is
 * marked as typed, so the check screen shows it.
 */
export async function copyOrderBill(input: CopyOrderBillInput) {
  const user = await requirePermission(PERMISSIONS.BILL_MANAGE);

  const source = await loadBill(db, user.organizationId, input.fromBillId);
  const sourceLines = await loadLines(db, source.id);

  // An item switched off since the source bill cannot go on a new one. Leave it out and say so
  // in the new bill's note, rather than refusing the whole copy.
  const activeIds = new Set(
    (
      await db
        .select({ id: items.id })
        .from(items)
        .where(
          and(
            eq(items.organizationId, user.organizationId),
            eq(items.isActive, true),
            inArray(items.id, [...new Set(sourceLines.map((line) => line.itemId))]),
          ),
        )
    ).map((row) => row.id),
  );
  const lines = sourceLines.filter((line) => activeIds.has(line.itemId));
  const skipped = [...new Set(sourceLines.filter((line) => !activeIds.has(line.itemId)).map((line) => line.itemName))];
  const note = skipped.length
    ? `ไม่ได้คัดลอก (วัตถุดิบถูกปิดใช้งาน): ${skipped.join(", ")}`.slice(0, 500)
    : undefined;

  const prices = await resolvePrices(
    db,
    user.organizationId,
    input.billDate,
    lines.map((line) => line.itemId),
  );

  return createOrderBill({
    locationId: input.locationId ?? source.locationId,
    billDate: input.billDate,
    slotId: input.slotId ?? source.slotId,
    note,
    lines: lines.map((line) => {
      const listPrice = prices.get(line.itemId)?.find((quote) => quote.unitId === line.unitId);
      return {
        menuId: line.menuId,
        itemId: line.itemId,
        unitId: line.unitId,
        supplierId: line.supplierId,
        quantities: line.quantitiesText,
        unitPrice: listPrice || line.unitPrice === null ? undefined : Number(line.unitPrice),
        deliveryNote: line.deliveryNote ?? undefined,
        deliverPreviousDay: line.deliverPreviousDay,
      };
    }),
  });
}

// ---------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------

export type OrderBillLineView = Awaited<ReturnType<typeof loadLines>>[number];

async function loadLines(executor: DbExecutor, billId: string) {
  const rows = await executor
    .select({
      id: orderBillLines.id,
      menuId: orderBillLines.menuId,
      menuName: menus.nameTh,
      itemId: orderBillLines.itemId,
      itemCode: items.code,
      itemName: items.nameTh,
      unitId: orderBillLines.unitId,
      unitName: units.nameTh,
      supplierId: orderBillLines.supplierId,
      supplierName: suppliers.nameTh,
      totalQty: orderBillLines.totalQty,
      unitPrice: orderBillLines.unitPrice,
      priceOverridden: orderBillLines.priceOverridden,
      deliveryNote: orderBillLines.deliveryNote,
      deliverPreviousDay: orderBillLines.deliverPreviousDay,
      sortOrder: orderBillLines.sortOrder,
    })
    .from(orderBillLines)
    .innerJoin(items, eq(items.id, orderBillLines.itemId))
    .innerJoin(units, eq(units.id, orderBillLines.unitId))
    .leftJoin(menus, eq(menus.id, orderBillLines.menuId))
    .leftJoin(suppliers, eq(suppliers.id, orderBillLines.supplierId))
    .where(eq(orderBillLines.billId, billId))
    .orderBy(asc(orderBillLines.sortOrder));

  const lineIds = rows.map((row) => row.id);
  const quantityRows = lineIds.length
    ? await executor
        .select({
          lineId: orderBillLineQuantities.lineId,
          mealPeriodId: orderBillLineQuantities.mealPeriodId,
          quantity: orderBillLineQuantities.quantity,
          sortOrder: mealPeriods.sortOrder,
        })
        .from(orderBillLineQuantities)
        .innerJoin(mealPeriods, eq(mealPeriods.id, orderBillLineQuantities.mealPeriodId))
        .where(inArray(orderBillLineQuantities.lineId, lineIds))
        .orderBy(asc(mealPeriods.sortOrder), asc(mealPeriods.code))
    : [];

  const byLine = new Map<string, { mealPeriodId: string; quantity: string }[]>();
  for (const row of quantityRows) {
    const list = byLine.get(row.lineId) ?? [];
    list.push({ mealPeriodId: row.mealPeriodId, quantity: row.quantity });
    byLine.set(row.lineId, list);
  }

  return rows.map((row) => {
    const periodQuantities = byLine.get(row.id) ?? [];
    return {
      ...row,
      periodQuantities,
      quantitiesText: formatPeriodQuantities(periodQuantities.map((entry) => entry.quantity)),
      amount: row.unitPrice === null ? null : mulQty(row.totalQty, row.unitPrice),
    };
  });
}

async function previousConfirmedBill(
  executor: DbExecutor,
  bill: { id: string; locationId: string; slotId: string; billDate: string },
) {
  const [previous] = await executor
    .select({ id: orderBills.id, billDate: orderBills.billDate })
    .from(orderBills)
    .where(
      and(
        eq(orderBills.locationId, bill.locationId),
        eq(orderBills.slotId, bill.slotId),
        eq(orderBills.status, "CONFIRMED"),
        lt(orderBills.billDate, bill.billDate),
        ne(orderBills.id, bill.id),
      ),
    )
    .orderBy(desc(orderBills.billDate))
    .limit(1);
  return previous ?? null;
}

async function recipeItemsByMenu(
  executor: DbExecutor,
  menuIds: string[],
  onDate: string,
): Promise<Map<string, { itemId: string; itemName: string }[]>> {
  const result = new Map<string, { itemId: string; itemName: string }[]>();
  if (menuIds.length === 0) return result;

  // The published version in force on the date, per menu.
  const versions = await executor
    .selectDistinctOn([recipes.menuId], { menuId: recipes.menuId, versionId: recipeVersions.id })
    .from(recipeVersions)
    .innerJoin(recipes, eq(recipes.id, recipeVersions.recipeId))
    .where(
      and(
        inArray(recipes.menuId, menuIds),
        eq(recipeVersions.isPublished, true),
        lte(recipeVersions.effectiveFrom, onDate),
      ),
    )
    .orderBy(recipes.menuId, desc(recipeVersions.effectiveFrom), desc(recipeVersions.versionNo));

  if (versions.length === 0) return result;
  const menuByVersion = new Map(versions.map((row) => [row.versionId, row.menuId]));

  const rows = await executor
    .select({ versionId: recipeItems.recipeVersionId, itemId: recipeItems.itemId, itemName: items.nameTh })
    .from(recipeItems)
    .innerJoin(items, eq(items.id, recipeItems.itemId))
    .where(inArray(recipeItems.recipeVersionId, [...menuByVersion.keys()]))
    .orderBy(asc(recipeItems.sortOrder));

  for (const row of rows) {
    const menuId = menuByVersion.get(row.versionId)!;
    const list = result.get(menuId) ?? [];
    list.push({ itemId: row.itemId, itemName: row.itemName });
    result.set(menuId, list);
  }
  return result;
}

async function runChecks(
  executor: DbExecutor,
  organizationId: string,
  bill: { id: string; locationId: string; slotId: string; billDate: string },
  preloaded?: Awaited<ReturnType<typeof loadLines>>,
): Promise<CheckFinding[]> {
  const lines = preloaded ?? (await loadLines(executor, bill.id));
  const menuIds = [...new Set(lines.map((line) => line.menuId).filter((id): id is string => !!id))];

  const [recipes, previous, prices] = await Promise.all([
    recipeItemsByMenu(executor, menuIds, bill.billDate),
    previousConfirmedBill(executor, bill),
    resolvePrices(
      executor,
      organizationId,
      bill.billDate,
      lines.map((line) => line.itemId),
    ),
  ]);

  let previousLines: PreviousLine[] = [];
  if (previous) {
    previousLines = (await loadLines(executor, previous.id)).map((line) => ({
      menuId: line.menuId,
      itemId: line.itemId,
      itemName: line.itemName,
      unitId: line.unitId,
      totalQty: line.totalQty,
    }));
  }

  const checkLines: CheckLine[] = lines.map((line) => ({
    menuId: line.menuId,
    menuName: line.menuName,
    itemId: line.itemId,
    itemName: line.itemName,
    unitId: line.unitId,
    unitName: line.unitName,
    supplierId: line.supplierId,
    totalQty: line.totalQty,
    unitPrice: line.unitPrice,
    priceOverridden: line.priceOverridden,
  }));

  return checkBill({
    lines: checkLines,
    recipeItems: recipes,
    previous: previous ? { billDate: previous.billDate, lines: previousLines } : null,
    prices,
  });
}

export async function getOrderBillDetail(user: SessionUser, billId: string) {
  const bill = await loadBill(db, user.organizationId, billId);

  const [lines, periods, header] = await Promise.all([
    loadLines(db, billId),
    listMealPeriods(user.organizationId),
    db
      .select({
        locationName: locations.nameTh,
        locationCode: locations.code,
        slotName: orderSlots.nameTh,
        createdByName: sql<string | null>`(select full_name from ${users} where ${users.id} = ${orderBills.createdBy})`,
        confirmedByName: sql<string | null>`(select full_name from ${users} where ${users.id} = ${orderBills.confirmedBy})`,
      })
      .from(orderBills)
      .innerJoin(locations, eq(locations.id, orderBills.locationId))
      .innerJoin(orderSlots, eq(orderSlots.id, orderBills.slotId))
      .where(eq(orderBills.id, billId))
      .limit(1),
  ]);

  const findings = bill.status === "CANCELLED" ? [] : await runChecks(db, user.organizationId, bill, lines);
  const total = sumQty(lines.map((line) => line.amount ?? "0"));

  return {
    bill: { ...bill, ...header[0]! },
    lines,
    periods,
    findings,
    total,
    canConfirm: !hasBlockingFindings(findings),
  };
}

export type OrderBillDetail = Awaited<ReturnType<typeof getOrderBillDetail>>;

export async function listOrderBills(
  organizationId: string,
  filters: { from: string; to: string; locationId?: string; status?: OrderBillStatus | "all" },
) {
  const conditions = [
    eq(orderBills.organizationId, organizationId),
    gte(orderBills.billDate, filters.from),
    lte(orderBills.billDate, filters.to),
  ];
  if (filters.locationId) conditions.push(eq(orderBills.locationId, filters.locationId));
  if (filters.status && filters.status !== "all") conditions.push(eq(orderBills.status, filters.status));

  return db
    .select({
      id: orderBills.id,
      billDate: orderBills.billDate,
      status: orderBills.status,
      locationId: orderBills.locationId,
      locationCode: locations.code,
      locationName: locations.nameTh,
      slotName: orderSlots.nameTh,
      slotSort: orderSlots.sortOrder,
      lineCount: sql<number>`(select count(*)::int from ${orderBillLines} where ${orderBillLines.billId} = ${orderBills.id})`,
      total: sql<string>`(select coalesce(sum(${orderBillLines.totalQty} * coalesce(${orderBillLines.unitPrice}, 0)), 0)::numeric(18,4)::text from ${orderBillLines} where ${orderBillLines.billId} = ${orderBills.id})`,
      unpricedCount: sql<number>`(select count(*)::int from ${orderBillLines} where ${orderBillLines.billId} = ${orderBills.id} and ${orderBillLines.unitPrice} is null)`,
    })
    .from(orderBills)
    .innerJoin(locations, eq(locations.id, orderBills.locationId))
    .innerJoin(orderSlots, eq(orderSlots.id, orderBills.slotId))
    .where(and(...conditions))
    .orderBy(desc(orderBills.billDate), asc(locations.code), asc(orderSlots.sortOrder))
    .limit(500);
}

/**
 * One building's day across every window: totals per window and per supplier, and — when
 * the day goes over the configured budget — the three most expensive menus, which is where a
 * manager looks first.
 */
export async function getBillDaySummary(organizationId: string, billDate: string, locationId: string) {
  const bills = await db
    .select({ id: orderBills.id, status: orderBills.status, slotName: orderSlots.nameTh })
    .from(orderBills)
    .innerJoin(orderSlots, eq(orderSlots.id, orderBills.slotId))
    .where(
      and(
        eq(orderBills.organizationId, organizationId),
        eq(orderBills.locationId, locationId),
        eq(orderBills.billDate, billDate),
        ne(orderBills.status, "CANCELLED"),
      ),
    )
    .orderBy(asc(orderSlots.sortOrder));

  const slots: { billId: string; slotName: string; status: string; total: string }[] = [];
  const bySupplier = new Map<string, { name: string; total: string }>();
  const byMenu = new Map<string, { name: string; slotName: string; total: string }>();

  for (const bill of bills) {
    const lines = await loadLines(db, bill.id);
    slots.push({
      billId: bill.id,
      slotName: bill.slotName,
      status: bill.status,
      total: sumQty(lines.map((line) => line.amount ?? "0")),
    });
    for (const line of lines) {
      const amount = line.amount ?? "0";
      const supplierKey = line.supplierId ?? "-";
      const supplier = bySupplier.get(supplierKey) ?? { name: line.supplierName ?? "ไม่ระบุผู้ขาย", total: "0" };
      supplier.total = sumQty([supplier.total, amount]);
      bySupplier.set(supplierKey, supplier);

      // "อื่น ๆ" is kitchen stock, not a menu's cost.
      if (line.menuId) {
        const menuKey = `${bill.id}:${line.menuId}`;
        const menu = byMenu.get(menuKey) ?? { name: line.menuName ?? "", slotName: bill.slotName, total: "0" };
        menu.total = sumQty([menu.total, amount]);
        byMenu.set(menuKey, menu);
      }
    }
  }

  const total = sumQty(slots.map((slot) => slot.total));
  const budget = await getSetting(organizationId, "bill_daily_budget");
  const overBudget = budget !== null && compareQty(total, budget) > 0;

  return {
    slots,
    suppliers: [...bySupplier.values()].sort((a, b) => compareQty(b.total, a.total)),
    total,
    budget,
    overBudget,
    topMenus: [...byMenu.values()].sort((a, b) => compareQty(b.total, a.total)).slice(0, 3),
  };
}

/**
 * The supplier order sheet for a date range, from confirmed bills only — a draft is not an
 * order yet. The number of drafts left out is returned so the screen can say so.
 */
export async function getVendorOrderSheet(
  organizationId: string,
  filters: { supplierId: string; from: string; to: string; locationId?: string },
) {
  const closedWeekdays = await getSetting(organizationId, "delivery_closed_weekdays");
  // A line delivered the day before belongs to a bill one (or, over a closed day, a few) days
  // after the delivery date, so read a little past the end of the range and filter after.
  const readTo = new Date(`${filters.to}T00:00:00Z`);
  readTo.setUTCDate(readTo.getUTCDate() + 7);
  const readToIso = readTo.toISOString().slice(0, 10);

  const conditions = [
    eq(orderBills.organizationId, organizationId),
    gte(orderBills.billDate, filters.from),
    lte(orderBills.billDate, readToIso),
    ne(orderBills.status, "CANCELLED"),
  ];
  if (filters.locationId) conditions.push(eq(orderBills.locationId, filters.locationId));

  const bills = await db
    .select({ id: orderBills.id, billDate: orderBills.billDate, status: orderBills.status })
    .from(orderBills)
    .where(and(...conditions));

  const confirmed = bills.filter((bill) => bill.status === "CONFIRMED");
  const draftsInRange = bills.filter(
    (bill) => bill.status === "DRAFT" && bill.billDate <= filters.to,
  ).length;

  const periods = await listMealPeriods(organizationId);
  const sheetLines = [];
  for (const bill of confirmed) {
    for (const line of await loadLines(db, bill.id)) {
      if (line.supplierId !== filters.supplierId) continue;
      sheetLines.push({
        billDate: bill.billDate,
        deliverPreviousDay: line.deliverPreviousDay,
        itemId: line.itemId,
        itemName: line.itemName,
        unitId: line.unitId,
        unitName: line.unitName,
        periodQuantities: new Map(line.periodQuantities.map((entry) => [entry.mealPeriodId, entry.quantity])),
      });
    }
  }

  const packRows = await db
    .select({
      itemId: supplierItems.itemId,
      packSize: supplierItems.packSize,
      supplierUnitId: supplierItems.purchaseUnitId,
      itemUnitId: items.purchaseUnitId,
    })
    .from(supplierItems)
    .innerJoin(items, eq(items.id, supplierItems.itemId))
    .where(and(eq(supplierItems.supplierId, filters.supplierId), eq(supplierItems.isActive, true)));
  const packRules = new Map<string, PackRule>();
  for (const row of packRows) {
    if (row.packSize !== null) {
      packRules.set(row.itemId, { unitId: row.supplierUnitId ?? row.itemUnitId, packSize: row.packSize });
    }
  }

  const sheet = buildVendorSheet({
    lines: sheetLines,
    periodIds: periods.map((period) => period.id),
    packRules,
    closedWeekdays,
  });

  // Keep only delivery days inside the requested range.
  const dates = sheet.dates.filter((date) => date >= filters.from && date <= filters.to);
  const rows = sheet.rows
    .map((row) => {
      const cells = new Map([...row.cells].filter(([date]) => dates.includes(date)));
      return {
        ...row,
        cells,
        total: sumQty([...cells.values()].map((cell) => cell.total)),
        orderTotal: sumQty([...cells.values()].map((cell) => cell.orderTotal)),
      };
    })
    .filter((row) => row.cells.size > 0);

  return { dates, rows, periods, draftsInRange, closedWeekdays };
}

// ---------------------------------------------------------------------------------------
// Excel downloads — permission-checked and audited like the report exports
// ---------------------------------------------------------------------------------------

export async function exportOrderBillWorkbook(billId: string) {
  const user = await requirePermission(PERMISSIONS.BILL_VIEW);
  const { buildBillWorkbook } = await import("@/lib/excel/bill-workbook");
  const { ORDER_BILL_STATUS_LABELS_TH } = await import("@/schemas/order-bill");
  const detail = await getOrderBillDetail(user, billId);

  const buffer = await buildBillWorkbook({
    title: {
      locationName: detail.bill.locationName,
      slotName: detail.bill.slotName,
      billDate: detail.bill.billDate,
      status: ORDER_BILL_STATUS_LABELS_TH[detail.bill.status],
    },
    periods: detail.periods,
    lines: detail.lines,
    total: detail.total,
  });

  await writeAuditLog(db, {
    organizationId: user.organizationId,
    userId: user.id,
    action: "EXPORT",
    entityType: "order_bill",
    entityId: billId,
    afterData: { format: "xlsx", lines: detail.lines.length },
  });

  const slotCode = detail.bill.slotName.replace(/[^0-9]/g, "").slice(0, 4) || "slot";
  // Codes may be Thai or hold quotes; a header can carry neither, so only ASCII letters stay.
  const locationCode = detail.bill.locationCode.replace(/[^A-Za-z0-9_-]/g, "") || "loc";
  return { buffer, filename: `bill_${locationCode}_${detail.bill.billDate}_${slotCode}.xlsx` };
}

export async function exportVendorWorkbook(filters: {
  supplierId: string;
  from: string;
  to: string;
  locationId?: string;
}) {
  const user = await requirePermission(PERMISSIONS.BILL_VIEW);
  const { buildVendorWorkbook } = await import("@/lib/excel/bill-workbook");

  const [supplier] = await db
    .select({ id: suppliers.id, code: suppliers.code, nameTh: suppliers.nameTh })
    .from(suppliers)
    .where(and(eq(suppliers.id, filters.supplierId), eq(suppliers.organizationId, user.organizationId)))
    .limit(1);
  if (!supplier) throw new AppError("NOT_FOUND", "ไม่พบผู้ขาย");

  const sheet = await getVendorOrderSheet(user.organizationId, filters);
  const buffer = await buildVendorWorkbook({
    supplierName: supplier.nameTh,
    from: filters.from,
    to: filters.to,
    periods: sheet.periods,
    dates: sheet.dates,
    rows: sheet.rows,
  });

  await writeAuditLog(db, {
    organizationId: user.organizationId,
    userId: user.id,
    action: "EXPORT",
    entityType: "vendor_order_sheet",
    entityId: supplier.id,
    afterData: { format: "xlsx", from: filters.from, to: filters.to, rows: sheet.rows.length },
  });

  const safeCode = supplier.code.replace(/[^A-Za-z0-9_-]/g, "") || "supplier";
  return { buffer, filename: `order_${safeCode}_${filters.from}_${filters.to}.xlsx` };
}
