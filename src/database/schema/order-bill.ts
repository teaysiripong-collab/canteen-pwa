import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { orderBillStatusEnum } from "./enums";
import { items, suppliers, units } from "./master-data";
import { mealPeriods, menus } from "./menu";
import { locations, organizations } from "./organization";
import { users } from "./auth";
import { money, primaryId, quantity, timestamps } from "./_shared";

/**
 * The service windows an order bill is written for — "06.00-07.00", "10.30-13.00" and so on.
 * They are not meal periods: each window's bill still splits every line into the day and
 * night shifts (the "30+20" notation), so the two are separate dimensions.
 */
export const orderSlots = pgTable(
  "order_slots",
  {
    id: primaryId(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    code: text("code").notNull(),
    nameTh: text("name_th").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex("order_slots_org_code_key").on(t.organizationId, t.code)],
);

/**
 * A price list as it arrived — usually the monthly price file. Lists are never edited after
 * they are saved: a correction is a newer list. The price in force for a date is the one from
 * the latest list whose `effective_from` is on or before it.
 */
export const priceLists = pgTable(
  "price_lists",
  {
    id: primaryId(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    nameTh: text("name_th").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    /** Name of the uploaded file, for traceability. The file itself is not stored. */
    sourceFileName: text("source_file_name"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("price_lists_org_effective_idx").on(t.organizationId, t.effectiveFrom)],
);

export const priceListItems = pgTable(
  "price_list_items",
  {
    id: primaryId(),
    priceListId: uuid("price_list_id")
      .notNull()
      .references(() => priceLists.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    /** The unit the price is quoted in. A bill line in another unit has no price from here. */
    unitId: uuid("unit_id")
      .notNull()
      .references(() => units.id, { onDelete: "restrict" }),
    unitPrice: money("unit_price").notNull(),
    /** The name exactly as written in the source file, so a mis-match can be traced back. */
    sourceName: text("source_name"),
    sourceRow: integer("source_row"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("price_list_items_key").on(t.priceListId, t.itemId, t.unitId),
    index("price_list_items_item_idx").on(t.itemId),
    check("price_list_items_price_non_negative", sql`${t.unitPrice} >= 0`),
  ],
);

/**
 * One order bill = one building, one date, one service window. Confirming it freezes the
 * prices on its lines, so a later price list never changes what a confirmed bill cost.
 */
export const orderBills = pgTable(
  "order_bills",
  {
    id: primaryId(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    billDate: date("bill_date").notNull(),
    slotId: uuid("slot_id")
      .notNull()
      .references(() => orderSlots.id, { onDelete: "restrict" }),
    status: orderBillStatusEnum("status").notNull().default("DRAFT"),
    /**
     * Optimistic lock. Every save must name the version it was editing; a save based on an
     * older version is refused instead of silently overwriting someone else's change.
     */
    version: integer("version").notNull().default(1),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    confirmedBy: uuid("confirmed_by").references(() => users.id, { onDelete: "set null" }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by").references(() => users.id, { onDelete: "set null" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    ...timestamps,
  },
  (t) => [
    /** A double-tap or two people starting the same bill cannot produce two live bills. */
    uniqueIndex("order_bills_live_key")
      .on(t.locationId, t.billDate, t.slotId)
      .where(sql`${t.status} <> 'CANCELLED'`),
    index("order_bills_org_date_idx").on(t.organizationId, t.billDate),
    check("order_bills_version_positive", sql`${t.version} > 0`),
  ],
);

export const orderBillLines = pgTable(
  "order_bill_lines",
  {
    id: primaryId(),
    billId: uuid("bill_id")
      .notNull()
      .references(() => orderBills.id, { onDelete: "cascade" }),
    /** Null for the "อื่น ๆ" group — items ordered for the kitchen rather than one menu. */
    menuId: uuid("menu_id").references(() => menus.id, { onDelete: "restrict" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => units.id, { onDelete: "restrict" }),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "restrict" }),
    /** Sum of the per-shift quantities, kept in step by the service. */
    totalQty: quantity("total_qty").notNull(),
    /** Price per `unit_id`. Null means no price was found; such a bill cannot be confirmed. */
    unitPrice: money("unit_price"),
    /** True when the buyer typed the price instead of taking it from the price list. */
    priceOverridden: boolean("price_overridden").notNull().default(false),
    /** Free text the supplier needs, e.g. "08.00" for a single early delivery. */
    deliveryNote: text("delivery_note"),
    /**
     * Delivered the day before the bill date — items that must be marinated overnight. The
     * vendor order sheet moves these to the previous day; the bill itself keeps them on the
     * day they are cooked.
     */
    deliverPreviousDay: boolean("deliver_previous_day").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    unique("order_bill_lines_key").on(t.billId, t.menuId, t.itemId).nullsNotDistinct(),
    index("order_bill_lines_bill_idx").on(t.billId),
    index("order_bill_lines_item_idx").on(t.itemId),
    check("order_bill_lines_total_positive", sql`${t.totalQty} > 0`),
    check(
      "order_bill_lines_price_non_negative",
      sql`${t.unitPrice} is null or ${t.unitPrice} >= 0`,
    ),
  ],
);

/** The "30+20" split of a bill line across the configured shifts. */
export const orderBillLineQuantities = pgTable(
  "order_bill_line_quantities",
  {
    id: primaryId(),
    lineId: uuid("line_id")
      .notNull()
      .references(() => orderBillLines.id, { onDelete: "cascade" }),
    mealPeriodId: uuid("meal_period_id")
      .notNull()
      .references(() => mealPeriods.id, { onDelete: "restrict" }),
    quantity: quantity("quantity").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("order_bill_line_quantities_key").on(t.lineId, t.mealPeriodId),
    check("order_bill_line_quantities_non_negative", sql`${t.quantity} >= 0`),
  ],
);
