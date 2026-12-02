/** Rows as CSV (RFC 4180), with a header row. Opens in Excel. */
export function toCsv<T extends Record<string, unknown>>(rows: T[], columns: (keyof T & string)[]): string {
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? '' : String(value);
    // Formula injection: a cell starting with = + - @ is text, not a formula.
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [columns.join(','), ...rows.map((row) => columns.map((column) => cell(row[column])).join(','))];
  // BOM so Excel reads UTF-8 names correctly.
  return `﻿${lines.join('\r\n')}\r\n`;
}
