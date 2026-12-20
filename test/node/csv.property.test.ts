/**
 * Properties of the CSV export (app/lib/csv.ts), checked against csv-parse, an independent RFC 4180 parser.
 * The example tests in test/workers/admin.test.ts stay: these cover what they can't enumerate.
 */
import { parse } from "csv-parse/sync";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { csvCell, defuseCell, toCsv } from "../../app/lib/csv.ts";

import { propertyRunFrom } from "./property-seed.ts";

const propertyRun = propertyRunFrom(process.env);

/** Characters a spreadsheet may treat as the start of a formula, or that hide one (tab, carriage return). */
const DANGEROUS_STARTS = ["=", "+", "-", "@", "\uFF1D", "\uFF0B", "\uFF0D", "\uFF20", "\t", "\r"];

/** Any string at all, plus strings built to start with (or hide behind whitespace) a dangerous character. */
const anyString = fc.string({ unit: "binary", maxLength: 40 });
const whitespace = fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\r", "\u00A0", "\u3000"), maxLength: 3 });
const risky = fc
  .tuple(whitespace, fc.constantFrom(...DANGEROUS_STARTS, '"', "'", ","), anyString)
  .map(([space, start, rest]) => `${space}${start}${rest}`);
const cellValue = fc.oneof(anyString, risky);
const row = fc.array(cellValue, { minLength: 1, maxLength: 6 });

function parseCsv(text: string): string[][] {
  const records: string[][] = parse(text, { bom: true, relax_column_count: true });
  return records;
}

describe("CSV export properties", () => {
  it("never exports a cell that starts with a formula character, tab or CR", () => {
    fc.assert(
      fc.property(cellValue, (value) => {
        const [[cell = ""] = []] = parseCsv(`${csvCell(value)}\r\n`);
        for (const start of DANGEROUS_STARTS) expect(cell.startsWith(start)).toBe(false);
        // Leading whitespace doesn't hide a formula either.
        for (const start of DANGEROUS_STARTS) expect(cell.trimStart().startsWith(start) && cell !== "").toBe(false);
      }),
      propertyRun(2000),
    );
  });

  it("keeps the quoting valid: a row parses back to exactly its cells, defused", () => {
    fc.assert(
      fc.property(row, (cells) => {
        expect(parseCsv(`${cells.map(csvCell).join(",")}\r\n`)).toEqual([cells.map(defuseCell)]);
      }),
      propertyRun(2000),
    );
  });

  it("round-trips a whole file, byte order mark and all", () => {
    fc.assert(
      fc.property(fc.array(row, { minLength: 1, maxLength: 5 }), (rows) => {
        const text = toCsv(rows);
        expect(text.startsWith("\uFEFF")).toBe(true);
        expect(text.endsWith("\r\n")).toBe(true);
        expect(parseCsv(text)).toEqual(rows.map((cells) => cells.map(defuseCell)));
      }),
      propertyRun(500),
    );
  });

  it("changes a safe value not at all, and a risky one only by a leading quote", () => {
    fc.assert(
      fc.property(cellValue, (value) => {
        const defused = defuseCell(value);
        expect(defused === value || defused === `'${value}`).toBe(true);
      }),
      propertyRun(100),
    );
    expect(defuseCell("plain text")).toBe("plain text");
    expect(defuseCell("")).toBe("");
    // Only a leading tab or carriage return counts: inside a cell they are ordinary text.
    expect(defuseCell("a\tb")).toBe("a\tb");
    expect(defuseCell("line one\r\nline two")).toBe("line one\r\nline two");
    expect(defuseCell("1 + 1 = 2")).toBe("1 + 1 = 2");
    expect(defuseCell("\t1")).toBe("'\t1");
  });
});
