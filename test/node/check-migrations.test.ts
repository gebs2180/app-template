import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { checkDir, findIssues, statements } from "../../scripts/check-migrations.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

function rules(sql: string) {
  return findIssues("migrations/0009_test.sql", sql).map((finding) => finding.rule);
}

describe("migration guard", () => {
  it("passes additive migrations: new tables, nullable or defaulted columns, indexes", () => {
    expect(
      rules(`CREATE TABLE \`a\` (\`id\` text PRIMARY KEY NOT NULL, \`n\` integer NOT NULL);
--> statement-breakpoint
ALTER TABLE \`a\` ADD \`note\` text;--> statement-breakpoint
ALTER TABLE \`a\` ADD \`count\` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX \`a_n_idx\` ON \`a\` (\`n\`);--> statement-breakpoint
DROP INDEX \`old_idx\`;`),
    ).toEqual([]);
  });

  it("flags drops, renames and NOT NULL columns without a default", () => {
    expect(rules("DROP TABLE `a`;")).toEqual(["drop"]);
    expect(rules("drop view v;")).toEqual(["drop"]);
    expect(rules("ALTER TABLE `waitlist` DROP COLUMN `last_release`;")).toEqual(["drop"]);
    expect(rules("ALTER TABLE `a` RENAME COLUMN `x` TO `y`;")).toEqual(["rename"]);
    expect(rules("ALTER TABLE `a` ADD `owner` text NOT NULL;")).toEqual(["not-null-without-default"]);
    expect(rules("ALTER TABLE `a` ADD COLUMN `owner` text NOT NULL REFERENCES `user`(`id`);")).toEqual([
      "not-null-without-default",
    ]);
  });

  it("flags drizzle-kit's SQLite table rebuild, which drops and renames", () => {
    const rebuild = `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_note\` (\`id\` text PRIMARY KEY NOT NULL);
--> statement-breakpoint
INSERT INTO \`__new_note\`("id") SELECT "id" FROM \`note\`;--> statement-breakpoint
DROP TABLE \`note\`;--> statement-breakpoint
ALTER TABLE \`__new_note\` RENAME TO \`note\`;--> statement-breakpoint
PRAGMA foreign_keys=ON;`;
    expect(rules(rebuild)).toEqual(["drop", "rename"]);
  });

  it("ignores SQL words inside comments, and passes a reviewed migration with a reason", () => {
    expect(rules("-- DROP TABLE a;\nCREATE TABLE b (id text);")).toEqual([]);
    expect(rules("-- migration-guard: unused since 0004, deployed first\nDROP TABLE `a`;")).toEqual([]);
    // The marker needs a reason.
    expect(rules("-- migration-guard:\nDROP TABLE `a`;")).toEqual(["drop"]);
  });

  it("keeps semicolons and dashes inside quoted text", () => {
    expect(rules("ALTER TABLE `a` ADD `b` text NOT NULL DEFAULT 'x--y;z';")).toEqual([]);
    expect(statements("INSERT INTO a VALUES ('a;b'); DROP INDEX c;")).toEqual([
      "INSERT INTO a VALUES ('a;b')",
      "DROP INDEX c",
    ]);
  });

  it("splits statements on semicolons and drizzle's breakpoints", () => {
    expect(statements("CREATE TABLE a (id text);--> statement-breakpoint\nDROP INDEX b;")).toEqual([
      "CREATE TABLE a (id text)",
      "DROP INDEX b",
    ]);
  });

  it("passes this repository's migrations", () => {
    expect(checkDir(resolve(repoRoot, "migrations"))).toEqual([]);
  });
});
