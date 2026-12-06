import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildBillWorkbook } from "../bill-workbook";
import { matchPriceRows, parsePrice, resolveUnit, suggestMapping, type ImportItem } from "../price-import";
import { detectFormat, readSpreadsheet, readXml2003 } from "../read-spreadsheet";
import { neutralizeFormula } from "../safe-cell";
import { toCsvTable } from "../../csv";

describe("neutralizeFormula", () => {
  it("defuses text Excel would run as a formula", () => {
    expect(neutralizeFormula('=HYPERLINK("http://x","คลิก")')).toBe('\'=HYPERLINK("http://x","คลิก")');
    expect(neutralizeFormula("+A1*2")).toBe("'+A1*2");
    expect(neutralizeFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(neutralizeFormula("\t=1+1")).toBe("'\t=1+1");
    expect(neutralizeFormula("-1+cmd")).toBe("'-1+cmd");
  });

  it("leaves numbers, including negative stored quantities, and ordinary Thai text alone", () => {
    expect(neutralizeFormula("-5.0000")).toBe("-5.0000");
    expect(neutralizeFormula("12")).toBe("12");
    expect(neutralizeFormula("ไก่บด")).toBe("ไก่บด");
  });

  it("is applied by the CSV export", () => {
    const csv = toCsvTable(["ชื่อ"], [["=1+1"], ["-3.5000"]]);
    expect(csv).toContain(`"'=1+1"`);
    expect(csv).toContain(`"-3.5000"`);
  });
});

describe("detectFormat", () => {
  it("decides by content, not by file name", () => {
    expect(detectFormat(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]))).toBe("xlsx");
    expect(detectFormat(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe("biff");
    expect(detectFormat(new TextEncoder().encode("<html>not excel</html>"))).toBe("unknown");
  });
});

const XML_2003 = `<?xml version="1.0"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="10.30-13.00">
  <Table>
   <Row><Cell><Data ss:Type="String">รายการ</Data></Cell><Cell><Data ss:Type="String">หน่วย</Data></Cell><Cell><Data ss:Type="String">ราคา</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">ไก่ &amp; หมู</Data></Cell><Cell ss:Index="3"><Data ss:Type="Number">106</Data></Cell></Row>
   <Row ss:Index="5"><Cell><Data ss:Type="String"><Font>กะหล่ำ</Font>ปลี</Data></Cell></Row>
  </Table>
 </Worksheet>
</Workbook>`;

describe("readXml2003 — the company's XML .xls", () => {
  it("reads cells, skipped columns (ss:Index), skipped rows and entities", () => {
    const result = readXml2003(XML_2003);
    if (!result.ok) throw new Error(result.message);
    expect(result.sheetName).toBe("10.30-13.00");
    expect(result.rows[1]).toEqual(["ไก่ & หมู", "", "106"]);
    expect(result.rows[3]).toEqual([]);
    expect(result.rows[4]).toEqual(["กะหล่ำปลี"]);
  });

  it("refuses a DTD rather than expand entities (billion laughs / XXE)", () => {
    const evil = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"></Workbook>`;
    expect(readXml2003(evil).ok).toBe(false);
  });
});

describe("readSpreadsheet", () => {
  it("reads an .xlsx, using the stored result of formula cells", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("ราคา");
    sheet.addRow(["รหัส", "รายการ", "หน่วย", "ราคา"]);
    sheet.addRow(["V01", "กะหล่ำปลีหั่น", "กก.", 49]);
    sheet.addRow(["V02", "ผักชี", "กก.", { formula: "40+5", result: 45 }]);
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());

    const result = await readSpreadsheet(bytes);
    if (!result.ok) throw new Error(result.message);
    expect(result.format).toBe("xlsx");
    expect(result.rows[1]).toEqual(["V01", "กะหล่ำปลีหั่น", "กก.", "49"]);
    expect(result.rows[2]![3]).toBe("45");
  });

  it("explains how to convert a binary .xls instead of failing silently", async () => {
    const result = await readSpreadsheet(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]));
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.message).toContain(".xlsx");
  });

  it("does not leak parser errors for a damaged file", async () => {
    const result = await readSpreadsheet(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]));
    expect(result).toEqual({ ok: false, message: "อ่านไฟล์ไม่ได้ ไฟล์อาจเสียหายหรือมีรหัสผ่าน" });
  });

  it("refuses an empty or oversized file", async () => {
    expect((await readSpreadsheet(new Uint8Array())).ok).toBe(false);
    expect((await readSpreadsheet(new Uint8Array(5 * 1024 * 1024 + 1))).ok).toBe(false);
  });
});

const UNITS = [
  { id: "u-kg", code: "KG", nameTh: "กิโลกรัม" },
  { id: "u-bag", code: "BAG", nameTh: "ถุง" },
  { id: "u-pack", code: "PACK", nameTh: "แพ็ก" },
];
const ITEMS: ImportItem[] = [
  { id: "i-cab", code: "V01", nameTh: "กะหล่ำปลีหั่น", aliases: [] },
  { id: "i-cab-raw", code: "V02", nameTh: "กะหล่ำปลี", aliases: [] },
  { id: "i-garlic", code: "S01", nameTh: "กระเทียมเจียว", aliases: [] },
  { id: "i-blood", code: "M01", nameTh: "เลือดไก่", aliases: ["เลือด"] },
];

describe("price import matching", () => {
  it("finds the header row and the right-most price column", () => {
    const rows = [["ใบราคา ธ.ค."], ["ลำดับ", "รายการ", "หน่วย", "ราคาเดือนก่อน", "ราคา"], ["1", "x", "กก.", "1", "2"]];
    expect(suggestMapping(rows)).toEqual({ name: 1, unit: 2, price: 4, code: undefined, startRow: 3 });
  });

  it("reads unit spellings and price formats seen in real files", () => {
    expect(resolveUnit("กก.", UNITS)?.id).toBe("u-kg");
    expect(resolveUnit("แพ็ค", UNITS)?.id).toBe("u-pack");
    expect(resolveUnit("ถุง ", UNITS)?.id).toBe("u-bag");
    expect(resolveUnit("ลัง", UNITS)).toBeNull();
    expect(parsePrice("1,234.50")).toBe(1234.5);
    expect(parsePrice("45 บาท")).toBe(45);
    expect(parsePrice("สี่สิบ")).toBeNull();
    expect(parsePrice("-5")).toBeNull();
  });

  it("matches ignoring spaces, and never takes the raw vegetable for the cut one", () => {
    const result = matchPriceRows({
      rows: [
        ["รายการ", "หน่วย", "ราคา"],
        ["กะหล่ำปลี หั่น", "กก.", "49"],
        ["กะหล่ำปลี", "กก.", "35"],
        ["เลือด", "ถุง", "50"],
      ],
      mapping: { name: 0, unit: 1, price: 2, startRow: 2 },
      items: ITEMS,
      units: UNITS,
    });
    expect(result.rows.map((row) => [row.itemId, row.unitPrice])).toEqual([
      ["i-cab", 49],
      ["i-cab-raw", 35],
      ["i-blood", 50],
    ]);
    expect(result.okCount).toBe(3);
  });

  it("flags the same name with two prices (กระเทียมเจียว 300 vs 170.5) instead of picking one", () => {
    const result = matchPriceRows({
      rows: [
        ["กระเทียมเจียว", "กก.", "300"],
        ["กระเทียมเจียว", "กก.", "170.5"],
      ],
      mapping: { name: 0, unit: 1, price: 2, startRow: 1 },
      items: ITEMS,
      units: UNITS,
    });
    expect(result.rows.map((row) => row.status)).toEqual(["ERROR", "ERROR"]);
    expect(result.rows[1]!.message).toContain("ราคาต่างกัน");
    expect(result.okCount).toBe(0);
  });

  it("skips an exact duplicate and category headings, and explains unknown names with a hint", () => {
    const result = matchPriceRows({
      rows: [
        ["ผัก", "", ""],
        ["กะหล่ำปลีหั่น", "กก.", "49"],
        ["กะหล่ำปลีหั่น", "กก.", "49"],
        ["กะหล่ำ", "กก.", "30"],
        ["เลือดไก่", "ก้อน", "5"],
        ["กะหล่ำปลี", "กก.", "abc"],
      ],
      mapping: { name: 0, unit: 1, price: 2, startRow: 1 },
      items: ITEMS,
      units: UNITS,
    });
    expect(result.rows.map((row) => row.status)).toEqual(["SKIP", "OK", "SKIP", "ERROR", "ERROR", "ERROR"]);
    expect(result.rows[3]!.message).toContain("ชื่อใกล้เคียง");
    expect(result.rows[4]!.message).toContain("ก้อน");
  });
});

describe("bill workbook", () => {
  it("writes numbers as numbers and neutralises formula-like text", async () => {
    const buffer = await buildBillWorkbook({
      title: { locationName: "อาคาร 16", slotName: "10.30-13.00", billDate: "2026-12-07", status: "ยืนยันแล้ว" },
      periods: [
        { id: "d", nameTh: "เช้า" },
        { id: "n", nameTh: "ดึก" },
      ],
      lines: [
        {
          menuName: "=cmd|' /C calc'!A0",
          itemName: "ไก่บด",
          unitName: "กิโลกรัม",
          supplierName: null,
          totalQty: "50.0000",
          unitPrice: "106.0000",
          amount: "5300.0000",
          deliveryNote: null,
          deliverPreviousDay: true,
          periodQuantities: [
            { mealPeriodId: "d", quantity: "30.0000" },
            { mealPeriodId: "n", quantity: "20.0000" },
          ],
        },
      ],
      total: "5300.0000",
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const row = workbook.worksheets[0]!.getRow(4);
    expect(row.getCell(1).value).toBe("'=cmd|' /C calc'!A0");
    expect(row.getCell(3).value).toBe(30);
    expect(row.getCell(5).value).toBe(50);
    expect(row.getCell(8).value).toBe(5300);
    expect(row.getCell(10).value).toBe("ส่งล่วงหน้า 1 วัน");
  });
});
