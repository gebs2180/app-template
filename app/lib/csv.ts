/**
 * CSV for files the owner opens in a spreadsheet (the waitlist export). Plain functions with no imports, so
 * test/node/csv.property.test.ts can check them against a standard parser.
 */

/**
 * A leading quote stops spreadsheets from running a visitor's text as a formula: one that starts (after any
 * whitespace) with =, +, - or @, or their full-width forms, which some spreadsheets read the same way, or with a tab or
 * carriage return.
 */
export function defuseCell(value: string): string {
  return /^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r]/u.test(value) ? `'${value}` : value;
}

/** One quoted CSV cell (RFC 4180), defused. */
export function csvCell(value: string): string {
  return `"${defuseCell(value).replaceAll('"', '""')}"`;
}

/** Rows of cells as a CSV file: CRLF line ends, and a byte order mark so Excel reads it as UTF-8. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return `\uFEFF${rows.map((cells) => cells.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
