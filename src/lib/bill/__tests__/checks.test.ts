import { describe, expect, it } from "vitest";
import { checkBill, hasBlockingFindings, type CheckContext, type CheckLine } from "../checks";

const KG = { unitId: "u-kg", unitName: "กก." };
const BAG = { unitId: "u-bag", unitName: "ถุง" };

function line(overrides: Partial<CheckLine> = {}): CheckLine {
  return {
    menuId: "m-curry",
    menuName: "แกงแพนงไก่",
    itemId: "i-chicken",
    itemName: "ไก่หั่นแกง",
    unitId: KG.unitId,
    unitName: KG.unitName,
    supplierId: "s-1",
    totalQty: "50.0000",
    unitPrice: "106.0000",
    priceOverridden: false,
    ...overrides,
  };
}

function context(overrides: Partial<CheckContext> = {}): CheckContext {
  return {
    lines: [line()],
    recipeItems: new Map(),
    previous: null,
    prices: new Map([["i-chicken", [{ ...KG, unitPrice: "106.0000" }]]]),
    ...overrides,
  };
}

const codes = (ctx: CheckContext) => checkBill(ctx).map((finding) => finding.code);

describe("checkBill — price and unit", () => {
  it("passes a bill whose every line is priced from the list", () => {
    const findings = checkBill(context());
    expect(findings).toEqual([]);
    expect(hasBlockingFindings(findings)).toBe(false);
  });

  it("blocks a line with no price anywhere", () => {
    const findings = checkBill(context({ lines: [line({ unitPrice: null })], prices: new Map() }));
    expect(findings.map((f) => f.code)).toEqual(["NO_PRICE"]);
    expect(hasBlockingFindings(findings)).toBe(true);
  });

  it("names the unit mismatch when the list prices the item in another unit (เลือดไก่: ถุง not ก้อน)", () => {
    const findings = checkBill(
      context({
        lines: [line({ itemId: "i-blood", itemName: "เลือดไก่", unitId: "u-piece", unitName: "ก้อน", unitPrice: null })],
        prices: new Map([["i-blood", [{ ...BAG, unitPrice: "50" }]]]),
      }),
    );
    expect(findings[0]!.code).toBe("UNIT_NOT_PRICED");
    expect(findings[0]!.message).toContain('"ถุง"');
    expect(hasBlockingFindings(findings)).toBe(true);
  });

  it("warns, without blocking, when a typed price differs from the list", () => {
    const findings = checkBill(context({ lines: [line({ unitPrice: "95", priceOverridden: true })] }));
    expect(findings.map((f) => f.code)).toEqual(["PRICE_DIFFERS_FROM_LIST"]);
    expect(findings[0]!.message).toContain("95");
    expect(findings[0]!.message).toContain("106");
    expect(hasBlockingFindings(findings)).toBe(false);
  });

  it("warns, without blocking, when a typed price has no list price to compare against", () => {
    const findings = checkBill(context({ lines: [line({ unitPrice: "92", priceOverridden: true })], prices: new Map() }));
    expect(findings.map((f) => f.code)).toEqual(["PRICE_NOT_IN_LIST"]);
    expect(findings[0]!.message).toContain("92");
    expect(hasBlockingFindings(findings)).toBe(false);
  });

  it("does not compare 106.0000 and 106 as different prices", () => {
    expect(codes(context({ lines: [line({ unitPrice: "106" })] }))).toEqual([]);
  });

  it("blocks an empty bill", () => {
    expect(codes(context({ lines: [] }))).toEqual(["EMPTY_BILL"]);
  });

  it("warns when a line has no supplier", () => {
    expect(codes(context({ lines: [line({ supplierId: null })] }))).toEqual(["NO_SUPPLIER"]);
  });
});

describe("checkBill — ตกบิล (missing from the bill)", () => {
  it("flags a recipe ingredient missing from that menu's lines", () => {
    const findings = checkBill(
      context({
        recipeItems: new Map([
          [
            "m-curry",
            [
              { itemId: "i-chicken", itemName: "ไก่หั่นแกง" },
              { itemId: "i-chili", itemName: "พริกชี้ฟ้าแดง" },
            ],
          ],
        ]),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ code: "IN_RECIPE_NOT_IN_BILL", itemId: "i-chili", severity: "WARNING" });
    expect(findings[0]!.message).toContain("พริกชี้ฟ้าแดง");
  });

  it("ignores recipes of menus that are not on this bill", () => {
    const ctx = context({
      recipeItems: new Map([["m-other", [{ itemId: "i-x", itemName: "x" }]]]),
    });
    expect(codes(ctx)).toEqual([]);
  });

  it("does not count the same item under another menu as covering the recipe", () => {
    const ctx = context({
      lines: [line({ menuId: "m-other", menuName: "ผัดกะเพรา" })],
      recipeItems: new Map([["m-curry", [{ itemId: "i-chicken", itemName: "ไก่หั่นแกง" }]]]),
    });
    // m-curry is not on the bill at all, so nothing is reported for it.
    expect(codes(ctx)).toEqual([]);
  });
});

describe("checkBill — compared with the previous bill", () => {
  const previous = (lines: CheckContext["previous"] extends infer P ? P : never) => lines;

  it("lists what the previous bill had for the same menu but this one does not", () => {
    const findings = checkBill(
      context({
        previous: previous({
          billDate: "2026-11-30",
          lines: [
            { menuId: "m-curry", itemId: "i-chicken", itemName: "ไก่หั่นแกง", unitId: KG.unitId, totalQty: "50" },
            { menuId: "m-curry", itemId: "i-basil", itemName: "ใบโหระพา", unitId: KG.unitId, totalQty: "2" },
            { menuId: "m-gone", itemId: "i-x", itemName: "เมนูที่ไม่ได้ทำวันนี้", unitId: KG.unitId, totalQty: "9" },
          ],
        }),
      }),
    );
    expect(findings.map((f) => [f.code, f.itemId])).toEqual([["IN_PREVIOUS_NOT_IN_BILL", "i-basil"]]);
    expect(findings[0]!.message).toContain("2026-11-30");
  });

  it("flags a quantity that doubled or halved — the 5 typed as 50 mistake", () => {
    const prev = {
      billDate: "2026-11-30",
      lines: [{ menuId: "m-curry", itemId: "i-chicken", itemName: "ไก่หั่นแกง", unitId: KG.unitId, totalQty: "25" }],
    };
    expect(codes(context({ previous: prev }))).toEqual(["QTY_JUMP"]); // 50 vs 25 = ×2
    expect(codes(context({ previous: prev, lines: [line({ totalQty: "49" })] }))).toEqual([]);
    expect(codes(context({ previous: prev, lines: [line({ totalQty: "12.5" })] }))).toEqual(["QTY_JUMP"]);
  });

  it("does not compare quantities in different units", () => {
    const prev = {
      billDate: "2026-11-30",
      lines: [{ menuId: "m-curry", itemId: "i-chicken", itemName: "ไก่หั่นแกง", unitId: BAG.unitId, totalQty: "1" }],
    };
    expect(codes(context({ previous: prev }))).toEqual([]);
  });

  it("notes items that are new compared with the previous bill of a menu it already had", () => {
    const prev = {
      billDate: "2026-11-30",
      lines: [{ menuId: "m-curry", itemId: "i-basil", itemName: "ใบโหระพา", unitId: KG.unitId, totalQty: "2" }],
    };
    const result = codes(context({ previous: prev }));
    expect(result).toContain("NEW_SINCE_PREVIOUS");
    expect(result).toContain("IN_PREVIOUS_NOT_IN_BILL");
  });

  it("orders errors before warnings before notes", () => {
    const findings = checkBill(
      context({
        lines: [line({ unitPrice: null }), line({ itemId: "i-2", itemName: "ข", supplierId: null })],
        prices: new Map([["i-2", [{ ...KG, unitPrice: "1" }]]]),
        previous: {
          billDate: "2026-11-30",
          lines: [{ menuId: "m-curry", itemId: "i-3", itemName: "ค", unitId: KG.unitId, totalQty: "1" }],
        },
      }),
    );
    const severities = findings.map((f) => f.severity);
    expect(severities).toEqual([...severities].sort((a, b) => "EWI".indexOf(a[0]!) - "EWI".indexOf(b[0]!)));
    expect(severities[0]).toBe("ERROR");
  });
});
