import { describe, expect, it } from "vitest";
import { buildVendorSheet, deliveryDateFor, roundUpToPack, type VendorSheetLine } from "../vendor-sheet";

const DAY = "p-day";
const NIGHT = "p-night";

function line(overrides: Partial<VendorSheetLine> & { day?: string; night?: string } = {}): VendorSheetLine {
  const { day = "30", night = "20", ...rest } = overrides;
  return {
    billDate: "2026-11-24",
    deliverPreviousDay: false,
    itemId: "i-mince",
    itemName: "อกไก่บด",
    unitId: "u-kg",
    unitName: "กก.",
    periodQuantities: new Map([
      [DAY, day],
      [NIGHT, night],
    ]),
    ...rest,
  };
}

describe("deliveryDateFor", () => {
  it("keeps the bill date unless the line is delivered the day before", () => {
    expect(deliveryDateFor("2026-11-24", false)).toBe("2026-11-24");
    expect(deliveryDateFor("2026-11-24", true)).toBe("2026-11-23");
  });

  it("skips days the supplier does not deliver — the day before Monday is Saturday", () => {
    // 2026-11-23 is a Monday.
    expect(deliveryDateFor("2026-11-23", true, [0])).toBe("2026-11-21");
  });

  it("cannot loop when every day is closed", () => {
    expect(deliveryDateFor("2026-11-23", true, [0, 1, 2, 3, 4, 5, 6])).toMatch(/^2026-11-1\d$/);
  });
});

describe("roundUpToPack", () => {
  it("rounds eggs up to trays of 150 (550 -> 600)", () => {
    expect(roundUpToPack("550", "150")).toBe("600.0000");
  });

  it("leaves an exact multiple alone and still rounds a sliver over", () => {
    expect(roundUpToPack("450", "150")).toBe("450.0000");
    expect(roundUpToPack("450.0001", "150")).toBe("600.0000");
  });

  it("does nothing without a pack size, with a zero pack, or for zero quantity", () => {
    expect(roundUpToPack("7", null)).toBe("7");
    expect(roundUpToPack("7", "0")).toBe("7");
    expect(roundUpToPack("0", "150")).toBe("0");
  });
});

describe("buildVendorSheet", () => {
  it("adds the same item from several menus on the same day, shift by shift", () => {
    const sheet = buildVendorSheet({
      lines: [line(), line({ day: "10", night: "5" })],
      periodIds: [DAY, NIGHT],
      packRules: new Map(),
    });
    const cell = sheet.rows[0]!.cells.get("2026-11-24")!;
    expect(cell.periods).toEqual(["40.0000", "25.0000"]);
    expect(cell.total).toBe("65.0000");
  });

  it("moves an overnight-marinate line to the previous day and keeps its shift split", () => {
    // Minced chicken for 25 Nov's stuffed bitter gourd arrives on 24 Nov with that day's mince.
    const sheet = buildVendorSheet({
      lines: [line(), line({ billDate: "2026-11-25", deliverPreviousDay: true, day: "25", night: "15" })],
      periodIds: [DAY, NIGHT],
      packRules: new Map(),
    });
    expect(sheet.dates).toEqual(["2026-11-24"]);
    const cell = sheet.rows[0]!.cells.get("2026-11-24")!;
    expect(cell.periods).toEqual(["55.0000", "35.0000"]);
    expect(cell.movedFrom).toEqual(["2026-11-25"]);
  });

  it("rounds a day's total to the pack only when the line is in the pack's unit", () => {
    const eggs = { itemId: "i-egg", itemName: "ไข่ไก่", unitId: "u-egg", unitName: "ฟอง" };
    const sheet = buildVendorSheet({
      lines: [line({ ...eggs, day: "300", night: "250" })],
      periodIds: [DAY, NIGHT],
      packRules: new Map([["i-egg", { unitId: "u-egg", packSize: "150" }]]),
    });
    const cell = sheet.rows[0]!.cells.get("2026-11-24")!;
    expect(cell.total).toBe("550.0000");
    expect(cell.orderTotal).toBe("600.0000");

    const otherUnit = buildVendorSheet({
      lines: [line({ ...eggs, unitId: "u-tray", unitName: "แผง", day: "3", night: "0" })],
      periodIds: [DAY, NIGHT],
      packRules: new Map([["i-egg", { unitId: "u-egg", packSize: "150" }]]),
    });
    expect(otherUnit.rows[0]!.cells.get("2026-11-24")!.orderTotal).toBe("3.0000");
  });

  it("keeps the same item in two units as two rows instead of adding them", () => {
    const sheet = buildVendorSheet({
      lines: [line(), line({ unitId: "u-bag", unitName: "ถุง", day: "2", night: "0" })],
      periodIds: [DAY, NIGHT],
      packRules: new Map(),
    });
    expect(sheet.rows).toHaveLength(2);
  });

  it("totals a row across days", () => {
    const sheet = buildVendorSheet({
      lines: [line(), line({ billDate: "2026-11-25" })],
      periodIds: [DAY, NIGHT],
      packRules: new Map(),
    });
    expect(sheet.dates).toEqual(["2026-11-24", "2026-11-25"]);
    expect(sheet.rows[0]!.total).toBe("100.0000");
  });
});
