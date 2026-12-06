import { compareQty, divQty, isZero, subQty } from "@/lib/quantity";

/**
 * Bill checks — the rules a person used to apply by eye before a bill went out.
 *
 * Everything here is pure: the service loads the bill, the recipes, the previous bill for the
 * same window and the price list, and this module only compares them. That keeps every rule
 * testable without a database, and it means the checks never change data — they report.
 *
 * Severity decides what happens next:
 * - ERROR blocks confirmation (a bill with no price or a unit the price is not quoted in would
 *   produce a wrong cost).
 * - WARNING is shown prominently and must be looked at, but a person may still confirm.
 * - INFO is context — what changed since the previous bill.
 */

export type CheckSeverity = "ERROR" | "WARNING" | "INFO";

export type CheckCode =
  | "NO_PRICE"
  | "UNIT_NOT_PRICED"
  | "PRICE_DIFFERS_FROM_LIST"
  | "PRICE_NOT_IN_LIST"
  | "IN_RECIPE_NOT_IN_BILL"
  | "IN_PREVIOUS_NOT_IN_BILL"
  | "NEW_SINCE_PREVIOUS"
  | "QTY_JUMP"
  | "EMPTY_BILL"
  | "NO_SUPPLIER";

export type CheckFinding = {
  code: CheckCode;
  severity: CheckSeverity;
  menuId: string | null;
  itemId: string | null;
  /** Thai sentence for the person reading the bill. */
  message: string;
};

export type CheckLine = {
  menuId: string | null;
  menuName: string | null;
  itemId: string;
  itemName: string;
  unitId: string;
  unitName: string;
  supplierId: string | null;
  totalQty: string;
  unitPrice: string | null;
  priceOverridden: boolean;
};

export type PriceQuote = { unitId: string; unitName: string; unitPrice: string };

export type PreviousLine = {
  menuId: string | null;
  itemId: string;
  itemName: string;
  unitId: string;
  totalQty: string;
};

export type CheckContext = {
  lines: CheckLine[];
  /** Items in each menu's recipe in force on the bill date, keyed by menu id. */
  recipeItems: Map<string, { itemId: string; itemName: string }[]>;
  /** Lines of the most recent earlier confirmed bill for the same building and window. */
  previous: { billDate: string; lines: PreviousLine[] } | null;
  /** Price list quotes in force on the bill date, keyed by item id. */
  prices: Map<string, PriceQuote[]>;
};

/** A quantity at least this many times the previous one (or at most its inverse) is flagged. */
export const QTY_JUMP_FACTOR = 2;

const SEVERITY_ORDER: Record<CheckSeverity, number> = { ERROR: 0, WARNING: 1, INFO: 2 };

function menuLabel(menuName: string | null): string {
  return menuName ?? "อื่น ๆ";
}

function key(menuId: string | null, itemId: string): string {
  return `${menuId ?? "-"}:${itemId}`;
}

export function checkBill(context: CheckContext): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const { lines } = context;

  if (lines.length === 0) {
    findings.push({
      code: "EMPTY_BILL",
      severity: "ERROR",
      menuId: null,
      itemId: null,
      message: "บิลนี้ยังไม่มีรายการ",
    });
    return findings;
  }

  // --- price and unit ---------------------------------------------------------------
  for (const line of lines) {
    const quotes = context.prices.get(line.itemId) ?? [];
    const sameUnit = quotes.find((quote) => quote.unitId === line.unitId);
    const where = `${menuLabel(line.menuName)} · ${line.itemName}`;

    if (line.unitPrice === null) {
      if (quotes.length > 0 && !sameUnit) {
        findings.push({
          code: "UNIT_NOT_PRICED",
          severity: "ERROR",
          menuId: line.menuId,
          itemId: line.itemId,
          message: `${where}: สั่งเป็น "${line.unitName}" แต่ราคามีเฉพาะหน่วย ${quotes
            .map((quote) => `"${quote.unitName}"`)
            .join(", ")} — เปลี่ยนหน่วยให้ตรงกับราคา หรือกรอกราคาเอง`,
        });
      } else {
        findings.push({
          code: "NO_PRICE",
          severity: "ERROR",
          menuId: line.menuId,
          itemId: line.itemId,
          message: `${where}: ไม่มีราคาในรายการราคาที่ใช้อยู่ — กรอกราคาเองหรือนำเข้ารายการราคาใหม่`,
        });
      }
      continue;
    }

    if (sameUnit && compareQty(sameUnit.unitPrice, line.unitPrice) !== 0) {
      findings.push({
        code: "PRICE_DIFFERS_FROM_LIST",
        severity: "WARNING",
        menuId: line.menuId,
        itemId: line.itemId,
        message: `${where}: ราคาในบิล ${trim(line.unitPrice)} ไม่ตรงกับรายการราคา ${trim(
          sameUnit.unitPrice,
        )} บาท/${sameUnit.unitName}`,
      });
    } else if (!sameUnit) {
      // A typed price with nothing to compare it to: allowed, but someone should look once.
      findings.push({
        code: "PRICE_NOT_IN_LIST",
        severity: "WARNING",
        menuId: line.menuId,
        itemId: line.itemId,
        message: `${where}: ราคา ${trim(line.unitPrice)} บาท/${line.unitName} กรอกเอง ไม่มีในรายการราคาให้เทียบ`,
      });
    }
  }

  for (const line of lines) {
    if (!line.supplierId) {
      findings.push({
        code: "NO_SUPPLIER",
        severity: "WARNING",
        menuId: line.menuId,
        itemId: line.itemId,
        message: `${menuLabel(line.menuName)} · ${line.itemName}: ยังไม่ได้ระบุผู้ขาย จะไม่อยู่ในใบสั่งของผู้ขายรายใด`,
      });
    }
  }

  // --- recipe coverage ----------------------------------------------------------------
  // Only for menus that are on this bill: a recipe item missing from the bill is the classic
  // "ตกบิล" — the chilli nobody wrote down. It is a warning, never auto-filled: the person
  // decides whether this window really needs it.
  const billKeys = new Set(lines.map((line) => key(line.menuId, line.itemId)));
  const menusOnBill = new Map<string, string>();
  for (const line of lines) {
    if (line.menuId) menusOnBill.set(line.menuId, line.menuName ?? "");
  }

  for (const [menuId, menuName] of menusOnBill) {
    for (const recipeItem of context.recipeItems.get(menuId) ?? []) {
      if (!billKeys.has(key(menuId, recipeItem.itemId))) {
        findings.push({
          code: "IN_RECIPE_NOT_IN_BILL",
          severity: "WARNING",
          menuId,
          itemId: recipeItem.itemId,
          message: `${menuName}: สูตรมี "${recipeItem.itemName}" แต่บิลนี้ไม่มี`,
        });
      }
    }
  }

  // --- comparison with the previous bill ----------------------------------------------
  if (context.previous) {
    const { billDate, lines: previousLines } = context.previous;
    const previousByKey = new Map(previousLines.map((line) => [key(line.menuId, line.itemId), line]));

    for (const previous of previousLines) {
      // Only menus that are on this bill: a menu that rotated out is not "missing".
      if (previous.menuId !== null && !menusOnBill.has(previous.menuId)) continue;
      if (billKeys.has(key(previous.menuId, previous.itemId))) continue;

      const menuName =
        previous.menuId === null ? "อื่น ๆ" : (menusOnBill.get(previous.menuId) ?? "");
      findings.push({
        code: "IN_PREVIOUS_NOT_IN_BILL",
        severity: "INFO",
        menuId: previous.menuId,
        itemId: previous.itemId,
        message: `${menuName}: บิลวันที่ ${billDate} มี "${previous.itemName}" ${trim(
          previous.totalQty,
        )} แต่บิลนี้ไม่มี`,
      });
    }

    for (const line of lines) {
      const previous = previousByKey.get(key(line.menuId, line.itemId));
      const where = `${menuLabel(line.menuName)} · ${line.itemName}`;

      if (!previous) {
        if (line.menuId === null || hasMenu(previousLines, line.menuId)) {
          findings.push({
            code: "NEW_SINCE_PREVIOUS",
            severity: "INFO",
            menuId: line.menuId,
            itemId: line.itemId,
            message: `${where}: ไม่มีในบิลวันที่ ${billDate}`,
          });
        }
        continue;
      }

      // Different units cannot be compared as numbers.
      if (previous.unitId !== line.unitId || isZero(previous.totalQty)) continue;

      const ratio = divQty(line.totalQty, previous.totalQty);
      if (
        compareQty(ratio, QTY_JUMP_FACTOR) >= 0 ||
        compareQty(ratio, divQty(1, QTY_JUMP_FACTOR)) <= 0
      ) {
        findings.push({
          code: "QTY_JUMP",
          severity: "WARNING",
          menuId: line.menuId,
          itemId: line.itemId,
          message: `${where}: ${trim(line.totalQty)} ต่างจากบิลวันที่ ${billDate} (${trim(
            previous.totalQty,
          )}) ${describeChange(previous.totalQty, line.totalQty)} — ตรวจว่าพิมพ์ถูกหรือไม่`,
        });
      }
    }
  }

  return findings.sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
}

function hasMenu(lines: PreviousLine[], menuId: string): boolean {
  return lines.some((line) => line.menuId === menuId);
}

function describeChange(before: string, after: string): string {
  const diff = subQty(after, before);
  return compareQty(diff, 0) > 0 ? `เพิ่มขึ้น ${trim(diff)}` : `ลดลง ${trim(subQty(before, after))}`;
}

/** "12.5000" -> "12.5", for messages. */
function trim(value: string): string {
  return value.includes(".") ? value.replace(/\.?0+$/, "") : value;
}

export function hasBlockingFindings(findings: readonly CheckFinding[]): boolean {
  return findings.some((finding) => finding.severity === "ERROR");
}
