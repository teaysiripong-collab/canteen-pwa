import ExcelJS from "exceljs";

/**
 * Reads the first worksheet of an uploaded spreadsheet into rows of plain text.
 *
 * Accepted:
 * - .xlsx — Excel 2007 and later, the default format of Excel 2013.
 * - .xls saved as "XML Spreadsheet 2003" — what the company's own system exports under a .xls
 *   name. It is plain XML and is read here without an XML library, so no external entity or
 *   DTD is ever resolved.
 *
 * Refused, with a Thai message that says how to fix it:
 * - binary .xls (Excel 97–2003, the OLE2/BIFF format). Reading it safely needs a parser this
 *   project does not ship; Excel opens the file and "Save As .xlsx" converts it in seconds.
 *
 * The type is decided by the file's first bytes, never by its name, so a renamed file cannot
 * reach the wrong parser. Formulas are not evaluated: a formula cell yields the result Excel
 * stored with it, or nothing.
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 10_000;
const MAX_COLUMNS = 60;

export type SpreadsheetReadResult =
  | { ok: true; rows: string[][]; sheetName: string; format: "xlsx" | "xml2003" }
  | { ok: false; message: string };

export function detectFormat(bytes: Uint8Array): "xlsx" | "xml2003" | "biff" | "unknown" {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return "xlsx";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    return "biff";
  }
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 2048)).replace(/^﻿/, "");
  if (/^\s*<\?xml/.test(head) && /urn:schemas-microsoft-com:office:spreadsheet/.test(head)) return "xml2003";
  return "unknown";
}

export async function readSpreadsheet(bytes: Uint8Array): Promise<SpreadsheetReadResult> {
  if (bytes.length === 0) return { ok: false, message: "ไฟล์ว่างเปล่า" };
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return { ok: false, message: `ไฟล์ใหญ่เกิน ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` };
  }

  const format = detectFormat(bytes);
  try {
    switch (format) {
      case "xlsx":
        return await readXlsx(bytes);
      case "xml2003":
        return readXml2003(new TextDecoder("utf-8").decode(bytes));
      case "biff":
        return {
          ok: false,
          message:
            "ไฟล์นี้เป็น Excel แบบเก่า (.xls 97-2003) ที่ระบบอ่านไม่ได้ — เปิดใน Excel แล้วเลือก “บันทึกเป็น” ชนิด Excel Workbook (.xlsx) แล้วอัปโหลดใหม่",
        };
      default:
        return { ok: false, message: "ไม่ใช่ไฟล์ Excel ที่รองรับ (รองรับ .xlsx และ .xls แบบ XML Spreadsheet 2003)" };
    }
  } catch {
    // Parser internals never reach the user; a damaged file is simply unreadable.
    return { ok: false, message: "อ่านไฟล์ไม่ได้ ไฟล์อาจเสียหายหรือมีรหัสผ่าน" };
  }
}

async function readXlsx(bytes: Uint8Array): Promise<SpreadsheetReadResult> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  const sheet = workbook.worksheets.find((candidate) => candidate.state === "visible") ?? workbook.worksheets[0];
  if (!sheet) return { ok: false, message: "ไม่พบแผ่นงานในไฟล์" };
  if (sheet.rowCount > MAX_ROWS) return { ok: false, message: `ไฟล์มีมากกว่า ${MAX_ROWS} แถว` };

  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const values: string[] = [];
    const width = Math.min(row.cellCount, MAX_COLUMNS);
    for (let column = 1; column <= width; column += 1) {
      values.push(cellText(row.getCell(column).value));
    }
    rows[rowNumber - 1] = values;
  });
  return { ok: true, rows: Array.from(rows, (row) => row ?? []), sheetName: sheet.name, format: "xlsx" };
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value) return cellText((value as { result?: ExcelJS.CellValue }).result ?? null);
    if ("richText" in value) {
      return (value as { richText: { text: string }[] }).richText.map((run) => run.text).join("").trim();
    }
    if ("text" in value) return String((value as { text: unknown }).text ?? "").trim();
    if ("error" in value) return "";
  }
  return "";
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Exported for tests. */
export function readXml2003(xml: string): SpreadsheetReadResult {
  // A DTD is the vehicle for entity expansion attacks; this format never needs one.
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    return { ok: false, message: "ไฟล์มีโครงสร้างที่ไม่อนุญาต" };
  }

  const worksheet = /<(?:ss:)?Worksheet\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Worksheet>/i.exec(xml);
  if (!worksheet) return { ok: false, message: "ไม่พบแผ่นงานในไฟล์" };
  const sheetName = decodeEntities(/(?:ss:)?Name="([^"]*)"/i.exec(worksheet[1] ?? "")?.[1] ?? "Sheet1");
  const body = worksheet[2] ?? "";

  const rows: string[][] = [];
  const rowPattern = /<(?:ss:)?Row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Row>)/gi;
  let rowIndex = 0;
  for (let rowMatch = rowPattern.exec(body); rowMatch; rowMatch = rowPattern.exec(body)) {
    const explicitRow = /(?:ss:)?Index="(\d+)"/i.exec(rowMatch[1] ?? "");
    rowIndex = explicitRow ? Number(explicitRow[1]) : rowIndex + 1;
    if (rowIndex > MAX_ROWS) return { ok: false, message: `ไฟล์มีมากกว่า ${MAX_ROWS} แถว` };

    const values: string[] = [];
    const cellPattern = /<(?:ss:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/gi;
    let column = 0;
    const rowBody = rowMatch[2] ?? "";
    for (let cellMatch = cellPattern.exec(rowBody); cellMatch; cellMatch = cellPattern.exec(rowBody)) {
      const attributes = cellMatch[1] ?? "";
      const explicitColumn = /(?:ss:)?Index="(\d+)"/i.exec(attributes);
      column = explicitColumn ? Number(explicitColumn[1]) : column + 1;
      if (column > MAX_COLUMNS) break;

      const data = /<(?:ss:)?Data\b[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/i.exec(cellMatch[2] ?? "");
      // Rich text inside <Data> carries <Font> tags; only the text matters.
      const text = data ? decodeEntities((data[1] ?? "").replace(/<[^>]+>/g, "")).trim() : "";
      while (values.length < column - 1) values.push("");
      values[column - 1] = text;

      const merge = /(?:ss:)?MergeAcross="(\d+)"/i.exec(attributes);
      if (merge) column += Number(merge[1]);
    }
    rows[rowIndex - 1] = values;
  }

  return { ok: true, rows: Array.from(rows, (row) => row ?? []), sheetName, format: "xml2003" };
}
