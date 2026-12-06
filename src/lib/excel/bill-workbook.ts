import ExcelJS from "exceljs";
import { formatThaiDate } from "@/lib/date";
import { toNumber } from "@/lib/quantity";
import { safeCellValue } from "./safe-cell";

/**
 * Excel downloads for bills. Every text cell goes through the formula guard; numbers are
 * written as numbers (not text) so the recipient can add them up, and the money columns carry
 * a two-decimal format.
 */

const MONEY = "#,##0.00;-#,##0.00;\"-\"";
const QTY = "#,##0.###";
const FONT = { name: "Tahoma", size: 10 };

function text(value: string | null | undefined): string {
  return value === null || value === undefined ? "" : String(safeCellValue(value));
}

function styleHeader(row: ExcelJS.Row) {
  row.font = { ...FONT, bold: true };
  row.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEEF0F4" } };
    cell.border = { bottom: { style: "thin", color: { argb: "FFCBD1DA" } } };
  });
}

export type BillWorkbookInput = {
  title: { locationName: string; slotName: string; billDate: string; status: string };
  periods: { id: string; nameTh: string }[];
  lines: {
    menuName: string | null;
    itemName: string;
    unitName: string;
    supplierName: string | null;
    totalQty: string;
    unitPrice: string | null;
    amount: string | null;
    deliveryNote: string | null;
    deliverPreviousDay: boolean;
    periodQuantities: { mealPeriodId: string; quantity: string }[];
  }[];
  total: string;
};

export async function buildBillWorkbook(input: BillWorkbookInput): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Canteen ERP";
  const sheet = workbook.addWorksheet(text(input.title.slotName).slice(0, 31) || "บิล", {
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  sheet.addRow([
    text(`บิลสั่งวัตถุดิบ ${input.title.locationName} · ${input.title.slotName} · ${formatThaiDate(input.title.billDate)} (${input.title.status})`),
  ]).font = { ...FONT, bold: true, size: 12 };
  sheet.addRow([]);

  const header = sheet.addRow([
    "เมนู",
    "รายการ",
    ...input.periods.map((period) => text(period.nameTh)),
    "รวม",
    "หน่วย",
    "ราคา/หน่วย",
    "เป็นเงิน",
    "ผู้ขาย",
    "หมายเหตุการส่ง",
  ]);
  styleHeader(header);

  for (const line of input.lines) {
    const quantities = input.periods.map((period) => {
      const entry = line.periodQuantities.find((row) => row.mealPeriodId === period.id);
      return entry ? toNumber(entry.quantity) : 0;
    });
    const note = [line.deliverPreviousDay ? "ส่งล่วงหน้า 1 วัน" : "", line.deliveryNote ?? ""].filter(Boolean).join(" · ");
    const row = sheet.addRow([
      text(line.menuName ?? "อื่น ๆ"),
      text(line.itemName),
      ...quantities,
      toNumber(line.totalQty),
      text(line.unitName),
      line.unitPrice === null ? null : toNumber(line.unitPrice),
      line.amount === null ? null : toNumber(line.amount),
      text(line.supplierName ?? ""),
      text(note),
    ]);
    row.font = FONT;
    const first = 3;
    for (let column = first; column <= first + input.periods.length; column += 1) row.getCell(column).numFmt = QTY;
    row.getCell(first + input.periods.length + 2).numFmt = MONEY;
    row.getCell(first + input.periods.length + 3).numFmt = MONEY;
  }

  const totalRow = sheet.addRow([]);
  const amountColumn = 3 + input.periods.length + 3;
  totalRow.getCell(amountColumn - 1).value = "รวมทั้งบิล";
  totalRow.getCell(amountColumn).value = toNumber(input.total);
  totalRow.getCell(amountColumn).numFmt = MONEY;
  totalRow.font = { ...FONT, bold: true };

  sheet.columns.forEach((column, index) => {
    column.width = index === 0 ? 26 : index === 1 ? 30 : 12;
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export type VendorWorkbookInput = {
  supplierName: string;
  from: string;
  to: string;
  periods: { id: string; nameTh: string }[];
  dates: string[];
  rows: {
    itemName: string;
    unitName: string;
    packSize: string | null;
    cells: Map<string, { periods: string[]; orderTotal: string }>;
    orderTotal: string;
  }[];
};

export async function buildVendorWorkbook(input: VendorWorkbookInput): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Canteen ERP";
  const sheet = workbook.addWorksheet("ใบสั่ง", {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 1 },
  });

  sheet.addRow([
    text(`ใบสั่งซื้อ ${input.supplierName} · ${formatThaiDate(input.from)} – ${formatThaiDate(input.to)}`),
  ]).font = { ...FONT, bold: true, size: 12 };
  sheet.addRow([]);

  const perDay = input.periods.length + 1;
  const dateRow = sheet.addRow(["รายการ", "หน่วย", ...input.dates.flatMap((date) => [formatThaiDate(date), ...Array(perDay - 1).fill("")]), "รวม"]);
  const subRow = sheet.addRow(["", "", ...input.dates.flatMap(() => [...input.periods.map((period) => text(period.nameTh)), "สั่ง"]), ""]);
  styleHeader(dateRow);
  styleHeader(subRow);
  input.dates.forEach((_, index) => {
    const start = 3 + index * perDay;
    sheet.mergeCells(dateRow.number, start, dateRow.number, start + perDay - 1);
  });

  for (const row of input.rows) {
    const values: (string | number | null)[] = [
      text(row.packSize ? `${row.itemName} (แพ็กละ ${toNumber(row.packSize)})` : row.itemName),
      text(row.unitName),
    ];
    for (const date of input.dates) {
      const cell = row.cells.get(date);
      for (let index = 0; index < input.periods.length; index += 1) {
        const value = cell ? toNumber(cell.periods[index] ?? "0") : 0;
        values.push(value === 0 ? null : value);
      }
      values.push(cell ? toNumber(cell.orderTotal) : null);
    }
    values.push(toNumber(row.orderTotal));
    const added = sheet.addRow(values);
    added.font = FONT;
    added.eachCell((cell, column) => {
      if (column > 2) cell.numFmt = QTY;
    });
  }

  sheet.columns.forEach((column, index) => {
    column.width = index === 0 ? 32 : index === 1 ? 8 : 9;
  });

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
