/**
 * One CSV cell that a spreadsheet will show as text, never run as a formula
 * (security review 2026-12-14). A value starting with = + - @, a tab or a
 * carriage return gets a leading apostrophe, except a plain number such as a
 * credit note's "-50.00". Quotes, commas and line breaks are quoted.
 */
export type CsvCellValue = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export function spreadsheetCell(value: CsvCellValue): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The same cell, always quoted (for exports whose readers expect every field quoted). */
export function quotedSpreadsheetCell(value: CsvCellValue): string {
  const cell = spreadsheetCell(value);
  return cell.startsWith('"') ? cell : `"${cell}"`;
}
