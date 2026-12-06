/**
 * Spreadsheet formula injection guard (OWASP "CSV Injection").
 *
 * A cell whose text starts with = + - @ or a tab/carriage return is run as a formula when the
 * file is opened in Excel — an item name like `=HYPERLINK("http://evil", "คลิก")` would become
 * a live link in a manager's export. Such text is prefixed with an apostrophe, which Excel
 * shows as plain text. Real numbers, including negative ones such as "-5.0000", pass through
 * unchanged so totals still add up.
 */
const NUMBER = /^[-+]?\d+(\.\d+)?$/;
const DANGEROUS_START = /^[=+\-@\t\r]/;

export function neutralizeFormula(value: string): string {
  if (NUMBER.test(value)) return value;
  return DANGEROUS_START.test(value) ? `'${value}` : value;
}

export function safeCellValue<T extends string | number | null | undefined>(value: T): T | string {
  return typeof value === "string" ? neutralizeFormula(value) : value;
}
