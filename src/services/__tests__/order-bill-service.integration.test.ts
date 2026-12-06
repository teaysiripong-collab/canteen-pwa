import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";
import postgres from "postgres";
import { PERMISSIONS, type PermissionCode, type RoleCode } from "@/lib/permissions";

/**
 * Order bills (บิลสั่งวัตถุดิบ). What matters: a bill is never half-saved, two people cannot
 * overwrite each other, a bill with a missing price cannot be confirmed, a confirmed bill's
 * cost never moves when prices change, and the supplier sheet only carries confirmed bills.
 */
const ALL = Object.values(PERMISSIONS) as PermissionCode[];
const actor = {
  id: "",
  organizationId: "",
  email: "integration-bill@canteen.local",
  fullName: "Integration Bill Writer",
  defaultLocationId: null,
  defaultLocationName: null,
  roleCodes: ["MANAGER"] as RoleCode[],
  permissions: [...ALL],
};

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  requirePermission: vi.fn(async (required: string | string[]) => {
    const list = Array.isArray(required) ? required : [required];
    if (!list.every((code) => (actor.permissions as string[]).includes(code))) {
      const { AppError } = await import("@/lib/errors");
      throw new AppError("FORBIDDEN");
    }
    return actor;
  }),
  requireUser: vi.fn(async () => actor),
  getCurrentUser: vi.fn(async () => actor),
  getRequestMetadata: vi.fn(async () => ({ ipAddress: "127.0.0.1", userAgent: "vitest" })),
}));

const { db } = await import("@/database/client");
const schema = await import("@/database/schema");
const {
  auditLogs,
  appSettings,
  items,
  locations,
  menus,
  orderBillLines,
  orderBills,
  organizations,
  priceLists,
  recipeItems,
  recipeVersions,
  recipes,
  supplierItems,
  suppliers,
  units,
  users,
} = schema;
const bills = await import("@/services/order-bill-service");
const { createPriceList, resolvePrices } = await import("@/services/price-list-service");

const MONDAY = "2031-03-10";
const TUESDAY = "2031-03-11";
const PREVIOUS_MONDAY = "2031-03-03";

const ids = {
  location: "",
  slot: "",
  slot2: "",
  supplier: "",
  kg: "",
  fong: "",
  bag: "",
  chicken: "",
  egg: "",
  chili: "",
  menu: "",
};

async function purgeBills() {
  const rows = await db
    .select({ id: orderBills.id })
    .from(orderBills)
    .where(eq(orderBills.organizationId, actor.organizationId));
  const billIds = rows.map((row) => row.id);
  if (billIds.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, billIds));
    await db.delete(orderBills).where(inArray(orderBills.id, billIds));
  }
}

async function purgePrices() {
  const rows = await db
    .select({ id: priceLists.id })
    .from(priceLists)
    .where(and(eq(priceLists.organizationId, actor.organizationId), like(priceLists.nameTh, "TEST-BILL%")));
  const listIds = rows.map((row) => row.id);
  if (listIds.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, listIds));
    await db.delete(priceLists).where(inArray(priceLists.id, listIds));
  }
}

async function upsertItem(code: string, nameTh: string, unitId: string) {
  const [row] = await db
    .insert(items)
    .values({
      organizationId: actor.organizationId,
      code,
      nameTh,
      baseUnitId: unitId,
      purchaseUnitId: unitId,
    })
    .onConflictDoUpdate({ target: [items.organizationId, items.code], set: { nameTh, isActive: true } })
    .returning();
  return row!.id;
}

function line(overrides: Partial<Parameters<typeof bills.createOrderBill>[0]["lines"][number]> = {}) {
  return {
    menuId: ids.menu,
    itemId: ids.chicken,
    unitId: ids.kg,
    supplierId: ids.supplier,
    quantities: "30+20",
    unitPrice: undefined,
    deliveryNote: undefined,
    deliverPreviousDay: false,
    ...overrides,
  };
}

function billInput(overrides: Partial<Parameters<typeof bills.createOrderBill>[0]> = {}) {
  return {
    locationId: ids.location,
    billDate: MONDAY,
    slotId: ids.slot,
    note: undefined,
    lines: [line()],
    ...overrides,
  };
}

async function detail(billId: string) {
  return bills.getOrderBillDetail(actor, billId);
}

beforeAll(async () => {
  const [organization] = await db.select().from(organizations).limit(1);
  if (!organization) throw new Error("Run `npm run db:seed` before the integration tests.");
  actor.organizationId = organization.id;

  await db.delete(users).where(eq(users.email, actor.email));
  const [userRow] = await db
    .insert(users)
    .values({ organizationId: organization.id, email: actor.email, fullName: actor.fullName })
    .returning();
  actor.id = userRow!.id;

  const unitRows = await db.select().from(units);
  ids.kg = unitRows.find((unit) => unit.code === "KG")!.id;
  ids.fong = unitRows.find((unit) => unit.code === "FONG")!.id;
  ids.bag = unitRows.find((unit) => unit.code === "BAG")!.id;

  const [b16] = await db
    .select()
    .from(locations)
    .where(and(eq(locations.organizationId, organization.id), eq(locations.code, "B16")));
  ids.location = b16!.id;

  const slotRows = await bills.listOrderSlots(organization.id);
  if (slotRows.length < 2) throw new Error("Seed order slots first (`npm run db:seed`).");
  ids.slot = slotRows[0]!.id;
  ids.slot2 = slotRows[1]!.id;

  const [supplier] = await db
    .insert(suppliers)
    .values({ organizationId: organization.id, code: "TEST-BILL-SUP", nameTh: "ผู้ขายทดสอบบิล" })
    .onConflictDoUpdate({ target: [suppliers.organizationId, suppliers.code], set: { nameTh: "ผู้ขายทดสอบบิล" } })
    .returning();
  ids.supplier = supplier!.id;

  ids.chicken = await upsertItem("TEST-BILL-CHICKEN", "ไก่หั่นแกง (ทดสอบบิล)", ids.kg);
  ids.egg = await upsertItem("TEST-BILL-EGG", "ไข่ไก่ (ทดสอบบิล)", ids.fong);
  ids.chili = await upsertItem("TEST-BILL-CHILI", "พริกชี้ฟ้าแดง (ทดสอบบิล)", ids.kg);

  await db
    .insert(supplierItems)
    .values({ supplierId: ids.supplier, itemId: ids.egg, purchaseUnitId: ids.fong, packSize: "150" })
    .onConflictDoUpdate({
      target: [supplierItems.supplierId, supplierItems.itemId],
      set: { packSize: "150", purchaseUnitId: ids.fong, isActive: true },
    });

  const [menu] = await db
    .insert(menus)
    .values({ organizationId: organization.id, code: "TEST-BILL-MENU", nameTh: "แกงแพนงไก่ (ทดสอบบิล)" })
    .onConflictDoUpdate({ target: [menus.organizationId, menus.code], set: { isActive: true } })
    .returning();
  ids.menu = menu!.id;

  // A published recipe: chicken + chilli. The chilli is what bills "forget".
  await db.delete(recipes).where(eq(recipes.menuId, ids.menu));
  const [recipe] = await db.insert(recipes).values({ menuId: ids.menu, nameTh: "แกงแพนงไก่" }).returning();
  const [version] = await db
    .insert(recipeVersions)
    .values({ recipeId: recipe!.id, versionNo: 1, effectiveFrom: "2030-01-01", isPublished: true })
    .returning();
  await db.insert(recipeItems).values([
    { recipeVersionId: version!.id, itemId: ids.chicken, quantity: "50", unitId: ids.kg, sortOrder: 1 },
    { recipeVersionId: version!.id, itemId: ids.chili, quantity: "2", unitId: ids.kg, sortOrder: 2 },
  ]);

  await purgeBills();
  await purgePrices();
  await createPriceList({
    nameTh: "TEST-BILL March",
    effectiveFrom: "2031-03-01",
    lines: [
      { itemId: ids.chicken, unitId: ids.kg, unitPrice: 106 },
      { itemId: ids.chili, unitId: ids.kg, unitPrice: 80 },
      { itemId: ids.egg, unitId: ids.fong, unitPrice: 4.3 },
    ],
  });
});

beforeEach(async () => {
  actor.permissions = [...ALL];
  await purgeBills();
});

afterAll(async () => {
  await purgeBills();
  await purgePrices();
  await db.delete(appSettings).where(
    and(eq(appSettings.organizationId, actor.organizationId), eq(appSettings.key, "bill_daily_budget")),
  );
  await db.delete(recipes).where(eq(recipes.menuId, ids.menu));
  await db.delete(menus).where(eq(menus.id, ids.menu));
  await db.delete(supplierItems).where(eq(supplierItems.supplierId, ids.supplier));
  await db.delete(auditLogs).where(eq(auditLogs.userId, actor.id));
  await db.delete(users).where(eq(users.id, actor.id));
});

describe("saving a bill", () => {
  it("stores 30+20 as day 30 / night 20, total 50, priced from the list", async () => {
    const { billId, version } = await bills.createOrderBill(billInput());
    expect(version).toBe(1);

    const result = await detail(billId);
    const [first] = result.lines;
    expect(first!.periodQuantities.map((entry) => entry.quantity)).toEqual(["30.0000", "20.0000"]);
    expect(first!.totalQty).toBe("50.0000");
    expect(first!.unitPrice).toBe("106.0000");
    expect(first!.priceOverridden).toBe(false);
    expect(first!.amount).toBe("5300.0000");
    expect(result.total).toBe("5300.0000");
  });

  it("marks a typed price that differs from the list", async () => {
    const { billId } = await bills.createOrderBill(billInput({ lines: [line({ unitPrice: 95 })] }));
    const result = await detail(billId);
    expect(result.lines[0]!.unitPrice).toBe("95.0000");
    expect(result.lines[0]!.priceOverridden).toBe(true);
    expect(result.findings.map((finding) => finding.code)).toContain("PRICE_DIFFERS_FROM_LIST");
  });

  it("rejects a typo in the quantity and writes nothing at all", async () => {
    await expect(
      bills.createOrderBill(billInput({ lines: [line(), line({ itemId: ids.egg, unitId: ids.fong, quantities: "30++" })] })),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    const rows = await db.select().from(orderBills).where(eq(orderBills.organizationId, actor.organizationId));
    expect(rows).toHaveLength(0);
  });

  it("refuses a second live bill for the same building, date and window — the double tap", async () => {
    await bills.createOrderBill(billInput());
    await expect(bills.createOrderBill(billInput())).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("allows a new bill for the same window once the old one is cancelled", async () => {
    const { billId } = await bills.createOrderBill(billInput());
    await bills.cancelOrderBill(billId, "ทำบิลผิดวัน");
    await expect(bills.createOrderBill(billInput())).resolves.toMatchObject({ version: 1 });
  });

  it("refuses an inactive item", async () => {
    await db.update(items).set({ isActive: false }).where(eq(items.id, ids.chili));
    try {
      await expect(
        bills.createOrderBill(billInput({ lines: [line({ itemId: ids.chili })] })),
      ).rejects.toMatchObject({ code: "VALIDATION" });
    } finally {
      await db.update(items).set({ isActive: true }).where(eq(items.id, ids.chili));
    }
  });
});

describe("two people editing the same bill", () => {
  it("lets the first save win and refuses the stale one without changing anything", async () => {
    const { billId } = await bills.createOrderBill(billInput());

    // Both opened version 1.
    const first = await bills.updateOrderBill(billId, billInput({ lines: [line({ quantities: "40+20" })] }), 1);
    expect(first.version).toBe(2);

    await expect(
      bills.updateOrderBill(billId, billInput({ lines: [line({ quantities: "5+5" })] }), 1),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const result = await detail(billId);
    expect(result.lines[0]!.totalQty).toBe("60.0000");
    expect(result.bill.version).toBe(2);
  });

  it("records the lines before and after in the audit log", async () => {
    const { billId } = await bills.createOrderBill(billInput());
    await bills.updateOrderBill(billId, billInput({ lines: [line({ quantities: "40+20" })] }), 1);

    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, billId), eq(auditLogs.action, "UPDATE")));
    expect(JSON.stringify(entry!.beforeData)).toContain('"qty":"30+20"');
    expect(JSON.stringify(entry!.afterData)).toContain('"qty":"40+20"');
  });
});

describe("confirming", () => {
  it("blocks a bill with a line that has no price, then confirms once it is priced", async () => {
    const unpriced = await upsertItem("TEST-BILL-NOPRICE", "ของไม่มีราคา (ทดสอบบิล)", ids.kg);
    const { billId, version } = await bills.createOrderBill(
      billInput({ lines: [line(), line({ itemId: unpriced, quantities: "1" })] }),
    );

    const before = await detail(billId);
    expect(before.canConfirm).toBe(false);
    await expect(bills.confirmOrderBill(billId, version)).rejects.toMatchObject({ code: "VALIDATION" });

    const saved = await bills.updateOrderBill(
      billId,
      billInput({ lines: [line(), line({ itemId: unpriced, quantities: "1", unitPrice: 12 })] }),
      version,
    );
    const confirmed = await bills.confirmOrderBill(billId, saved.version);
    expect((await detail(billId)).bill.status).toBe("CONFIRMED");
    expect(confirmed.version).toBe(saved.version + 1);

    await db.delete(items).where(eq(items.id, unpriced)).catch(() => undefined);
  });

  it("blocks a line in a unit the list does not price, naming the priced unit", async () => {
    const { billId, version } = await bills.createOrderBill(
      billInput({ lines: [line({ itemId: ids.egg, unitId: ids.bag, quantities: "2" })] }),
    );
    const result = await detail(billId);
    expect(result.findings[0]).toMatchObject({ code: "UNIT_NOT_PRICED", severity: "ERROR" });
    await expect(bills.confirmOrderBill(billId, version)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("does not let a confirmed bill be edited", async () => {
    const { billId, version } = await bills.createOrderBill(billInput());
    const confirmed = await bills.confirmOrderBill(billId, version);
    await expect(bills.updateOrderBill(billId, billInput(), confirmed.version)).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("keeps a confirmed bill's cost when a newer price list arrives", async () => {
    const { billId, version } = await bills.createOrderBill(billInput());
    await bills.confirmOrderBill(billId, version);

    await createPriceList({
      nameTh: "TEST-BILL correction",
      effectiveFrom: "2031-03-05",
      lines: [{ itemId: ids.chicken, unitId: ids.kg, unitPrice: 200 }],
    });
    try {
      expect((await detail(billId)).total).toBe("5300.0000");
      // A new bill on the same date does take the new price.
      const fresh = await bills.createOrderBill(billInput({ slotId: ids.slot2 }));
      expect((await detail(fresh.billId)).total).toBe("10000.0000");
    } finally {
      await db.delete(priceLists).where(eq(priceLists.nameTh, "TEST-BILL correction"));
    }
  });

  it("needs bill.confirm — writing bills is not enough", async () => {
    const { billId, version } = await bills.createOrderBill(billInput());
    actor.permissions = ALL.filter((code) => code !== PERMISSIONS.BILL_CONFIRM);
    await expect(bills.confirmOrderBill(billId, version)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("does not let a read-only user write a bill", async () => {
    actor.permissions = [PERMISSIONS.BILL_VIEW];
    await expect(bills.createOrderBill(billInput())).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("reopens a confirmed bill only with bill.confirm, and audits the reason", async () => {
    const { billId, version } = await bills.createOrderBill(billInput());
    await bills.confirmOrderBill(billId, version);

    actor.permissions = ALL.filter((code) => code !== PERMISSIONS.BILL_CONFIRM);
    await expect(bills.reopenOrderBill(billId, "แก้จำนวนไก่")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(bills.cancelOrderBill(billId, "ยกเลิก")).rejects.toMatchObject({ code: "FORBIDDEN" });

    actor.permissions = [...ALL];
    await bills.reopenOrderBill(billId, "แก้จำนวนไก่");
    expect((await detail(billId)).bill.status).toBe("DRAFT");

    const [entry] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, billId), like(auditLogs.note, "เปิดแก้บิล%")));
    expect(entry!.note).toContain("แก้จำนวนไก่");
  });
});

describe("checks against the recipe and the previous bill", () => {
  it("warns that the recipe's chilli is missing from the bill", async () => {
    const { billId } = await bills.createOrderBill(billInput());
    const result = await detail(billId);
    const missing = result.findings.find((finding) => finding.code === "IN_RECIPE_NOT_IN_BILL");
    expect(missing).toMatchObject({ itemId: ids.chili, severity: "WARNING" });
    expect(result.canConfirm).toBe(true);
  });

  it("compares with the latest earlier confirmed bill of the same window", async () => {
    const previous = await bills.createOrderBill(
      billInput({
        billDate: PREVIOUS_MONDAY,
        lines: [line({ quantities: "10+5" }), line({ itemId: ids.chili, quantities: "2" })],
      }),
    );
    await bills.confirmOrderBill(previous.billId, previous.version);

    const { billId } = await bills.createOrderBill(billInput());
    const codes = (await detail(billId)).findings.map((finding) => [finding.code, finding.itemId]);
    expect(codes).toContainEqual(["QTY_JUMP", ids.chicken]); // 15 -> 50
    expect(codes).toContainEqual(["IN_PREVIOUS_NOT_IN_BILL", ids.chili]);
  });

  it("ignores a draft as the previous bill — only checked bills are a reference", async () => {
    await bills.createOrderBill(billInput({ billDate: PREVIOUS_MONDAY, lines: [line({ quantities: "1" })] }));
    const { billId } = await bills.createOrderBill(billInput());
    const codes = (await detail(billId)).findings.map((finding) => finding.code);
    expect(codes).not.toContain("QTY_JUMP");
  });
});

describe("copying a bill", () => {
  it("starts the next day from an earlier bill, re-pricing from the list in force", async () => {
    const source = await bills.createOrderBill(
      billInput({ lines: [line(), line({ itemId: ids.egg, unitId: ids.fong, quantities: "300+250" })] }),
    );
    const copy = await bills.copyOrderBill({ fromBillId: source.billId, billDate: TUESDAY });
    const result = await detail(copy.billId);
    expect(result.bill.billDate).toBe(TUESDAY);
    expect(result.lines.map((entry) => entry.quantitiesText)).toEqual(["30+20", "300+250"]);
    expect(result.lines.every((entry) => !entry.priceOverridden)).toBe(true);
  });

  it("leaves out an item switched off since, and says so, instead of refusing the copy", async () => {
    const source = await bills.createOrderBill(
      billInput({ lines: [line(), line({ itemId: ids.egg, unitId: ids.fong, quantities: "300+250" })] }),
    );
    await db.update(items).set({ isActive: false }).where(eq(items.id, ids.egg));
    try {
      const copy = await bills.copyOrderBill({ fromBillId: source.billId, billDate: TUESDAY });
      const result = await detail(copy.billId);
      expect(result.lines.map((entry) => entry.itemId)).toEqual([ids.chicken]);
      expect(result.bill.note).toContain("ไข่ไก่ (ทดสอบบิล)");
    } finally {
      await db.update(items).set({ isActive: true }).where(eq(items.id, ids.egg));
    }
  });
});

describe("cancelling", () => {
  it("does not cancel a bill a manager confirmed while the cancel was in flight", async () => {
    const { billId } = await bills.createOrderBill(billInput());
    // A second connection plays the manager: it holds the row while "confirming" it.
    const manager = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      const reserved = await manager.reserve();
      await reserved`begin`;
      await reserved`select id from order_bills where id = ${billId} for update`;

      // The store user (no bill.confirm) reads the bill as DRAFT, then waits on the row lock.
      actor.permissions = [PERMISSIONS.BILL_MANAGE];
      const cancelling = bills.cancelOrderBill(billId, "ทดสอบการแข่งกัน").then(
        () => "cancelled",
        (error: { code?: string }) => error.code,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      await reserved`update order_bills set status = 'CONFIRMED', version = version + 1 where id = ${billId}`;
      await reserved`commit`;
      reserved.release();

      expect(await cancelling).toBe("CONFLICT");
      const [row] = await db.select({ status: orderBills.status }).from(orderBills).where(eq(orderBills.id, billId));
      expect(row!.status).toBe("CONFIRMED");
    } finally {
      await manager.end();
    }
  });
});

describe("resolvePrices", () => {
  it("uses the latest list on or before the date and ignores lists from the future", async () => {
    await createPriceList({
      nameTh: "TEST-BILL April",
      effectiveFrom: "2031-04-01",
      lines: [{ itemId: ids.chicken, unitId: ids.kg, unitPrice: 150 }],
    });
    const march = await resolvePrices(db, actor.organizationId, "2031-03-31", [ids.chicken, ids.chili]);
    const april = await resolvePrices(db, actor.organizationId, "2031-04-02", [ids.chicken, ids.chili]);
    expect(march.get(ids.chicken)![0]!.unitPrice).toBe("106.0000");
    expect(april.get(ids.chicken)![0]!.unitPrice).toBe("150.0000");
    // Left out of April's file, so March's price still applies.
    expect(april.get(ids.chili)![0]!.unitPrice).toBe("80.0000");
    await db.delete(priceLists).where(eq(priceLists.nameTh, "TEST-BILL April"));
  });

  it("needs price_list.manage to import", async () => {
    actor.permissions = [PERMISSIONS.BILL_MANAGE];
    await expect(
      createPriceList({ nameTh: "TEST-BILL x", effectiveFrom: "2031-03-01", lines: [{ itemId: ids.chili, unitId: ids.kg, unitPrice: 1 }] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("supplier order sheet", () => {
  it("carries confirmed bills only, moves marinate lines to the day before, and rounds eggs to 150", async () => {
    const monday = await bills.createOrderBill(
      billInput({ lines: [line(), line({ itemId: ids.egg, unitId: ids.fong, quantities: "300+250" })] }),
    );
    await bills.confirmOrderBill(monday.billId, monday.version);

    const tuesday = await bills.createOrderBill(
      billInput({ billDate: TUESDAY, lines: [line({ quantities: "25+15", deliverPreviousDay: true })] }),
    );
    await bills.confirmOrderBill(tuesday.billId, tuesday.version);

    // A draft for Tuesday in another window: not an order yet.
    await bills.createOrderBill(billInput({ billDate: TUESDAY, slotId: ids.slot2, lines: [line({ quantities: "99" })] }));

    const sheet = await bills.getVendorOrderSheet(actor.organizationId, {
      supplierId: ids.supplier,
      from: MONDAY,
      to: TUESDAY,
    });
    expect(sheet.draftsInRange).toBe(1);
    expect(sheet.dates).toEqual([MONDAY]);

    const chicken = sheet.rows.find((row) => row.itemId === ids.chicken)!;
    const mondayCell = chicken.cells.get(MONDAY)!;
    expect(mondayCell.periods).toEqual(["55.0000", "35.0000"]);
    expect(mondayCell.movedFrom).toEqual([TUESDAY]);

    const egg = sheet.rows.find((row) => row.itemId === ids.egg)!;
    expect(egg.cells.get(MONDAY)!.total).toBe("550.0000");
    expect(egg.cells.get(MONDAY)!.orderTotal).toBe("600.0000");
  });
});

describe("day summary", () => {
  it("totals the windows and lists the costliest menus when over budget", async () => {
    await db
      .insert(appSettings)
      .values({ organizationId: actor.organizationId, key: "bill_daily_budget", value: 5000 })
      .onConflictDoUpdate({ target: [appSettings.organizationId, appSettings.key], set: { value: 5000 } });

    await bills.createOrderBill(billInput());
    await bills.createOrderBill(
      billInput({ slotId: ids.slot2, lines: [line({ quantities: "10" }), line({ menuId: null, itemId: ids.chili, quantities: "1" })] }),
    );

    const summary = await bills.getBillDaySummary(actor.organizationId, MONDAY, ids.location);
    expect(summary.slots).toHaveLength(2);
    expect(summary.total).toBe("6440.0000"); // 5300 + 1060 + 80
    expect(summary.overBudget).toBe(true);
    expect(summary.topMenus[0]!.total).toBe("5300.0000");
    // "อื่น ๆ" is not a menu and is not ranked.
    expect(summary.topMenus.every((menu) => menu.name !== "")).toBe(true);
    expect(summary.suppliers[0]!.total).toBe("6440.0000");
  });
});

describe("lines are never orphaned", () => {
  it("removes lines with their bill only through the cascade, never by hand", async () => {
    const { billId } = await bills.createOrderBill(billInput());
    const before = await db.select().from(orderBillLines).where(eq(orderBillLines.billId, billId));
    expect(before).toHaveLength(1);
    await db.delete(orderBills).where(eq(orderBills.id, billId));
    const after = await db.select().from(orderBillLines).where(eq(orderBillLines.billId, billId));
    expect(after).toHaveLength(0);
  });
});
