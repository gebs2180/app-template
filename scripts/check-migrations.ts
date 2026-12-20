/**
 * Fails when a migration could break a rollback: `wrangler rollback` swaps the code back but not the database, so the
 * older code must still work on the newer schema. Runs in CI's lint job.
 *
 *   node scripts/check-migrations.ts
 *
 * Flagged in any migrations/*.sql file:
 * - DROP TABLE, DROP VIEW and ALTER TABLE ... DROP COLUMN: older code still reads what was dropped.
 * - RENAME (a table or a column): older code still uses the old name. Drizzle's table rebuild for SQLite (create
 *   `__new_x`, copy, drop `x`, rename) is caught here too: read what it drops.
 * - ADD COLUMN ... NOT NULL without a DEFAULT: older code inserts rows without it (and SQLite refuses it on a table
 *   with rows).
 *
 * A flagged migration passes once a person has read it and added a line saying why it's safe, e.g.
 *   -- migration-guard: column unused since 0004, which shipped and was deployed first
 * Expand-then-contract is the usual way: add the new thing, deploy code that stops using the old, then drop it in a
 * later migration with this line. Exit 0 when clean, 1 with a list of findings.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { isMain } from "./lib/is-main.ts";

export const MIGRATIONS_DIR = "migrations";
/** The reviewed-and-safe marker. The reason after the colon is required. */
export const ALLOW_MARKER = /^[ \t]*--[ \t]*migration-guard:[ \t]*\S[^\n]*$/m;

export interface Finding {
  file: string;
  rule: "drop" | "rename" | "not-null-without-default";
  statement: string;
}

/**
 * SQL without comments, split into statements on semicolons. Quoted text ('...', "...", `...`) is kept whole, so a
 * `;` or `--` inside a string or name doesn't split or cut a statement. Good enough for drizzle-kit's output; not a
 * full SQL parser.
 */
export function statements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let i = 0;
  while (i < sql.length) {
    const char = sql[i] ?? "";
    if (char === "'" || char === '"' || char === "`") {
      // A quote is escaped by doubling it, which this loop reads as a closed string followed by a new one.
      const close = sql.indexOf(char, i + 1);
      const stop = close === -1 ? sql.length : close + 1;
      current += sql.slice(i, stop);
      i = stop;
    } else if (sql.startsWith("--", i)) {
      const newline = sql.indexOf("\n", i);
      i = newline === -1 ? sql.length : newline;
      current += " ";
    } else if (sql.startsWith("/*", i)) {
      const close = sql.indexOf("*/", i + 2);
      i = close === -1 ? sql.length : close + 2;
      current += " ";
    } else if (char === ";") {
      out.push(current);
      current = "";
      i++;
    } else {
      current += char;
      i++;
    }
  }
  out.push(current);
  return out.map((statement) => statement.replace(/\s+/g, " ").trim()).filter(Boolean);
}

export function findIssues(file: string, sql: string): Finding[] {
  if (ALLOW_MARKER.test(sql)) return [];
  return findRisks(file, sql);
}

/**
 * What findIssues flags, whether or not the file carries the migration-guard line. The owner-only paths gate
 * (scripts/check-owner-paths.ts) uses it: the session that wrote a migration can write that line too.
 */
export function findRisks(file: string, sql: string): Finding[] {
  const findings: Finding[] = [];
  for (const statement of statements(sql)) {
    const upper = statement.toUpperCase();
    if (/^DROP\s+(TABLE|VIEW)\b/.test(upper) || /^ALTER\s+TABLE\b.*\bDROP\s+(COLUMN\s+)?[`"[\w]/.test(upper)) {
      findings.push({ file, rule: "drop", statement });
    } else if (/^ALTER\s+TABLE\b.*\bRENAME\b/.test(upper)) {
      findings.push({ file, rule: "rename", statement });
    } else if (/^ALTER\s+TABLE\b.*\bADD\b/.test(upper) && /\bNOT\s+NULL\b/.test(upper) && !/\bDEFAULT\b/.test(upper)) {
      findings.push({ file, rule: "not-null-without-default", statement });
    }
  }
  return findings;
}

export function checkDir(dir: string): Finding[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .flatMap((name) => findIssues(`${MIGRATIONS_DIR}/${name}`, readFileSync(join(dir, name), "utf8")));
}

const EXPLAIN: Record<Finding["rule"], string> = {
  drop: "drops something the previous deploy's code may still read",
  rename: "renames something the previous deploy's code still uses by its old name",
  "not-null-without-default": "adds a NOT NULL column with no DEFAULT, which older code's inserts leave out",
};

if (isMain(import.meta.url)) {
  const findings = checkDir(resolve(MIGRATIONS_DIR));
  if (findings.length === 0) {
    console.log("Migrations: nothing that would break a rollback.");
  } else {
    for (const finding of findings) {
      console.error(`${finding.file}: ${EXPLAIN[finding.rule]}:\n  ${finding.statement.slice(0, 200)}`);
    }
    console.error(
      "\nA rollback swaps the code, not the database. If this is safe (expand first, contract later), add a line" +
        '\n"-- migration-guard: <why it is safe>" to the migration. See scripts/check-migrations.ts.',
    );
    process.exitCode = 1;
  }
}
