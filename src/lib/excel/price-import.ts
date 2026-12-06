/**
 * Turns the rows of a monthly price file into price list lines, without touching the database.
 *
 * Nothing is guessed. A name is matched to an item only when it is the same after spaces are
 * removed ("กะหล่ำปลี หั่น" = "กะหล่ำปลีหั่น"), or equals the item's code or one of its aliases.
 * A near miss is shown as a suggestion and the row stays an error until the file or the item
 * name is fixed — a cut and an uncut vegetable have different prices, so "close enough" is
 * exactly the mistake this screen exists to catch.
 */

export type ImportItem = { id: string; code: string; nameTh: string; aliases: string[] };
export type ImportUnit = { id: string; code: string; nameTh: string };

export type ColumnMapping = {
  /** 0-based column indexes. */
  name: number;
  unit: number;
  price: number;
  /** Optional item code column. */
  code?: number;
  /** 1-based first data row. */
  startRow: number;
};

export type ImportRowStatus = "OK" | "ERROR" | "SKIP";

export type ImportRow = {
  row: number;
  name: string;
  unitText: string;
  priceText: string;
  status: ImportRowStatus;
  message?: string;
  itemId?: string;
  itemName?: string;
  unitId?: string;
  unitName?: string;
  unitPrice?: number;
};

export function normalizeName(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, "").toLowerCase();
}

/** Common ways a unit is written in Thai price files, mapped to one spelling. */
const UNIT_SPELLINGS: Record<string, string[]> = {
  กิโลกรัม: ["กก", "กก.", "กิโล", "kg", "kgs", "กิโลกรัม"],
  กรัม: ["ก.", "กรัม", "g", "gm"],
  ลิตร: ["ล.", "ลิตร", "l", "ltr"],
  มิลลิลิตร: ["มล.", "มล", "ml"],
  แพ็ก: ["แพ็ค", "แพค", "แพ็ก", "pack", "pk"],
  ชิ้น: ["ชิ้น", "pcs", "pc"],
};

export function resolveUnit(text: string, units: readonly ImportUnit[]): ImportUnit | null {
  const key = normalizeName(text);
  if (key === "") return null;
  const direct = units.find((unit) => normalizeName(unit.nameTh) === key || normalizeName(unit.code) === key);
  if (direct) return direct;
  for (const [canonical, spellings] of Object.entries(UNIT_SPELLINGS)) {
    if (spellings.some((spelling) => normalizeName(spelling) === key)) {
      return units.find((unit) => normalizeName(unit.nameTh) === normalizeName(canonical)) ?? null;
    }
  }
  return null;
}

/** "1,234.50", "45 บาท", "฿12" -> number; anything else -> null. */
export function parsePrice(text: string): number | null {
  const cleaned = text.replace(/[,\s฿]|บาท/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value <= 9_999_999 ? value : null;
}

const HEADER_NAME = /รายการ|ชื่อ|วัตถุดิบ|สินค้า|item|name/i;
const HEADER_UNIT = /หน่วย|unit/i;
const HEADER_PRICE = /ราคา|price/i;
const HEADER_CODE = /รหัส|code/i;

/** Finds a header row in the first 20 rows and proposes a mapping; the user can change it. */
export function suggestMapping(rows: readonly string[][]): ColumnMapping | null {
  for (let index = 0; index < Math.min(rows.length, 20); index += 1) {
    const row = rows[index] ?? [];
    const name = row.findIndex((cell) => HEADER_NAME.test(cell) && !HEADER_PRICE.test(cell));
    const unit = row.findIndex((cell) => HEADER_UNIT.test(cell) && !HEADER_PRICE.test(cell));
    // The right-most price column: files often carry last month's price before this month's.
    let price = -1;
    row.forEach((cell, column) => {
      if (HEADER_PRICE.test(cell)) price = column;
    });
    if (name >= 0 && unit >= 0 && price >= 0) {
      const code = row.findIndex((cell) => HEADER_CODE.test(cell));
      return { name, unit, price, code: code >= 0 ? code : undefined, startRow: index + 2 };
    }
  }
  return null;
}

function suggestionFor(name: string, items: readonly ImportItem[]): string | undefined {
  const key = normalizeName(name);
  if (key.length < 2) return undefined;
  const candidates = items.filter((item) => {
    const other = normalizeName(item.nameTh);
    return other.includes(key) || key.includes(other);
  });
  return candidates.length > 0 ? candidates.slice(0, 3).map((item) => item.nameTh).join(", ") : undefined;
}

export function matchPriceRows(input: {
  rows: readonly string[][];
  mapping: ColumnMapping;
  items: readonly ImportItem[];
  units: readonly ImportUnit[];
}): { rows: ImportRow[]; okCount: number; errorCount: number; skipCount: number } {
  const { rows, mapping, items, units } = input;
  const byCode = new Map(items.map((item) => [normalizeName(item.code), item]));
  const byName = new Map<string, ImportItem>();
  for (const item of items) {
    byName.set(normalizeName(item.nameTh), item);
    for (const alias of item.aliases) {
      const key = normalizeName(alias);
      if (!byName.has(key)) byName.set(key, item);
    }
  }

  const result: ImportRow[] = [];
  const seen = new Map<string, ImportRow>();

  for (let index = Math.max(0, mapping.startRow - 1); index < rows.length; index += 1) {
    const cells = rows[index] ?? [];
    const name = (cells[mapping.name] ?? "").trim();
    const unitText = (cells[mapping.unit] ?? "").trim();
    const priceText = (cells[mapping.price] ?? "").trim();
    const codeText = mapping.code === undefined ? "" : (cells[mapping.code] ?? "").trim();
    const base = { row: index + 1, name, unitText, priceText };

    if (name === "" && priceText === "" && codeText === "") continue;
    if (priceText === "") {
      // Category headings ("ผัก", "เนื้อสัตว์") have a name and no price.
      result.push({ ...base, status: "SKIP", message: "ไม่มีราคา — ข้าม" });
      continue;
    }

    const price = parsePrice(priceText);
    if (price === null) {
      result.push({ ...base, status: "ERROR", message: `ราคา "${priceText}" ไม่ใช่ตัวเลข` });
      continue;
    }

    const item = (codeText ? byCode.get(normalizeName(codeText)) : undefined) ?? byName.get(normalizeName(name));
    if (!item) {
      const hint = suggestionFor(name, items);
      result.push({
        ...base,
        status: "ERROR",
        message: `ไม่พบวัตถุดิบ "${name || codeText}" ในระบบ${hint ? ` (ชื่อใกล้เคียง: ${hint})` : ""}`,
      });
      continue;
    }

    const unit = resolveUnit(unitText, units);
    if (!unit) {
      result.push({
        ...base,
        status: "ERROR",
        itemId: item.id,
        itemName: item.nameTh,
        message: unitText === "" ? "ไม่มีหน่วย" : `ไม่รู้จักหน่วย "${unitText}"`,
      });
      continue;
    }

    const row: ImportRow = {
      ...base,
      status: "OK",
      itemId: item.id,
      itemName: item.nameTh,
      unitId: unit.id,
      unitName: unit.nameTh,
      unitPrice: price,
    };

    const key = `${item.id}:${unit.id}`;
    const earlier = seen.get(key);
    if (earlier) {
      if (earlier.unitPrice === price) {
        result.push({ ...row, status: "SKIP", message: `ซ้ำกับแถว ${earlier.row} ราคาเดียวกัน — ข้าม` });
      } else {
        // Same item, same unit, two prices: someone has to decide which one is right.
        const message = `ชื่อซ้ำแต่ราคาต่างกัน: แถว ${earlier.row} = ${earlier.unitPrice}, แถว ${row.row} = ${price} — แก้ในไฟล์ให้เหลือแถวเดียว`;
        if (earlier.status === "OK") {
          earlier.status = "ERROR";
          earlier.message = message;
        }
        result.push({ ...row, status: "ERROR", message });
      }
      continue;
    }
    seen.set(key, row);
    result.push(row);
  }

  return {
    rows: result,
    okCount: result.filter((row) => row.status === "OK").length,
    errorCount: result.filter((row) => row.status === "ERROR").length,
    skipCount: result.filter((row) => row.status === "SKIP").length,
  };
}
