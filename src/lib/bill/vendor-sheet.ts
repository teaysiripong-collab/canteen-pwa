import { addDays } from "@/lib/date";
import { addQty, compareQty, isZero, mulQty, sumQty, toScaled } from "@/lib/quantity";

/**
 * The supplier's view of a week of bills: one row per item, one column group per delivery
 * day, one column per shift — the layout of a supplier order form.
 *
 * Two rules from the kitchen are applied here and nowhere else, so the bill keeps saying what
 * is cooked when, and only the supplier sheet says when it must arrive:
 * - Lines marked "deliver the day before" (meat that is marinated overnight) are moved to the
 *   previous delivery day, keeping their shift split.
 * - A day's total is rounded up to the supplier's pack size (eggs in trays of 150, for example)
 *   when the line is in the unit the pack is counted in.
 */

export type VendorSheetLine = {
  billDate: string;
  deliverPreviousDay: boolean;
  itemId: string;
  itemName: string;
  unitId: string;
  unitName: string;
  /** Quantity per meal period, in the order of `periodIds`. */
  periodQuantities: Map<string, string>;
};

export type PackRule = { unitId: string; packSize: string };

export type VendorSheetCell = {
  /** Per meal period, in `periodIds` order. */
  periods: string[];
  total: string;
  /** Rounded up to the pack size; equals `total` when there is no pack rule. */
  orderTotal: string;
  /** Names the bill dates whose lines were moved to this delivery day. */
  movedFrom: string[];
};

export type VendorSheetRow = {
  itemId: string;
  itemName: string;
  unitId: string;
  unitName: string;
  packSize: string | null;
  cells: Map<string, VendorSheetCell>;
  total: string;
  orderTotal: string;
};

/**
 * The delivery day for a line. `closedWeekdays` uses JavaScript's numbering (0 = Sunday) and
 * names days the supplier does not deliver, so "the day before Monday" becomes Saturday.
 */
export function deliveryDateFor(
  billDate: string,
  deliverPreviousDay: boolean,
  closedWeekdays: readonly number[] = [],
): string {
  if (!deliverPreviousDay) return billDate;
  let date = addDays(billDate, -1);
  // At most six steps back; a list closing all seven days cannot loop forever.
  for (let guard = 0; guard < 6 && closedWeekdays.includes(weekday(date)); guard += 1) {
    date = addDays(date, -1);
  }
  return date;
}

function weekday(isoDate: string): number {
  return new Date(`${isoDate}T00:00:00Z`).getUTCDay();
}

/** Rounds up to a whole number of packs. A pack size of zero or less means no rounding. */
export function roundUpToPack(quantity: string, packSize: string | null): string {
  if (packSize === null || compareQty(packSize, 0) <= 0 || isZero(quantity)) return quantity;
  // Exact on the scaled integers: 450.0001 needs a fourth pack, 450 does not.
  const scaledQty = toScaled(quantity);
  const scaledPack = toScaled(packSize);
  const packs = Math.ceil(scaledQty / scaledPack);
  return mulQty(packs, packSize);
}

export function buildVendorSheet(input: {
  lines: VendorSheetLine[];
  periodIds: string[];
  packRules: Map<string, PackRule>;
  closedWeekdays?: readonly number[];
}): { dates: string[]; rows: VendorSheetRow[] } {
  const { periodIds, packRules } = input;
  const rows = new Map<string, VendorSheetRow>();
  const dates = new Set<string>();

  for (const line of input.lines) {
    const deliveryDate = deliveryDateFor(line.billDate, line.deliverPreviousDay, input.closedWeekdays);
    dates.add(deliveryDate);

    // Lines of the same item in different units are different rows: 2 trays and 300 eggs
    // must not be added together as 302.
    const rowKey = `${line.itemId}:${line.unitId}`;
    const pack = packRules.get(line.itemId);
    const packSize = pack && pack.unitId === line.unitId ? pack.packSize : null;

    let row = rows.get(rowKey);
    if (!row) {
      row = {
        itemId: line.itemId,
        itemName: line.itemName,
        unitId: line.unitId,
        unitName: line.unitName,
        packSize,
        cells: new Map(),
        total: "0",
        orderTotal: "0",
      };
      rows.set(rowKey, row);
    }

    let cell = row.cells.get(deliveryDate);
    if (!cell) {
      cell = { periods: periodIds.map(() => "0"), total: "0", orderTotal: "0", movedFrom: [] };
      row.cells.set(deliveryDate, cell);
    }

    periodIds.forEach((periodId, index) => {
      cell!.periods[index] = addQty(cell!.periods[index]!, line.periodQuantities.get(periodId) ?? "0");
    });
    if (deliveryDate !== line.billDate && !cell.movedFrom.includes(line.billDate)) {
      cell.movedFrom.push(line.billDate);
    }
  }

  for (const row of rows.values()) {
    for (const cell of row.cells.values()) {
      cell.total = sumQty(cell.periods);
      cell.orderTotal = roundUpToPack(cell.total, row.packSize);
    }
    row.total = sumQty([...row.cells.values()].map((cell) => cell.total));
    row.orderTotal = sumQty([...row.cells.values()].map((cell) => cell.orderTotal));
  }

  return {
    dates: [...dates].sort(),
    rows: [...rows.values()].sort((a, b) => a.itemName.localeCompare(b.itemName, "th")),
  };
}
