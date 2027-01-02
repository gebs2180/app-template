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

  it("flags statements that delete or rewrite rows", () => {
    expect(rules("DELETE FROM `a`;")).toEqual(["delete"]);
    expect(rules("delete\n  from a where id = 1;")).toEqual(["delete"]);
    expect(rules("WITH old AS (SELECT id FROM a) DELETE FROM a WHERE id IN (SELECT id FROM old);")).toEqual(["delete"]);
    expect(rules("DELETE/* x */FROM[a];")).toEqual(["delete"]);
    expect(rules("UPDATE `a` SET `n` = 0;")).toEqual(["update"]);
    expect(rules("UPDATE OR IGNORE a SET n = 0;")).toEqual(["update"]);
    expect(rules("WITH x AS (SELECT 1) UPDATE a SET n = 0;")).toEqual(["update"]);
    expect(rules("INSERT INTO a (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET n = 0;")).toEqual(["update"]);
    expect(rules("REPLACE INTO a VALUES (1);")).toEqual(["update"]);
    expect(rules("INSERT OR REPLACE INTO a VALUES (1);")).toEqual(["update"]);
    expect(rules("CREATE TABLE a (id text PRIMARY KEY ON CONFLICT REPLACE);")).toEqual(["update"]);
  });

  it("flags a trigger, which changes what older code's writes do", () => {
    expect(rules("CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; END;")).toEqual(["trigger"]);
    expect(rules("CREATE TEMP TRIGGER IF NOT EXISTS t AFTER INSERT ON a BEGIN DELETE FROM b; END;")).toEqual([
      "trigger",
    ]);
    expect(rules("CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; UPDATE b SET n = 0; END;")).toEqual([
      "trigger",
      "update",
    ]);
  });

  it("passes foreign keys' ON DELETE and ON UPDATE, plain inserts, and the same words inside quotes", () => {
    for (const action of ["no action", "cascade", "restrict", "set null", "set default"]) {
      expect(
        rules(`CREATE TABLE a (b text, FOREIGN KEY (b) REFERENCES c(id) ON UPDATE ${action} ON DELETE ${action});`),
        action,
      ).toEqual([]);
      expect(rules(`ALTER TABLE a ADD b text REFERENCES c(id) ON DELETE ${action} ON UPDATE ${action};`)).toEqual([]);
    }
    expect(rules("INSERT INTO a VALUES ('DELETE FROM b', 'it''s an update');")).toEqual([]);
    expect(rules("ALTER TABLE a ADD `update` text DEFAULT 'drop me; rename';")).toEqual([]);
    expect(rules("CREATE TABLE a (updated_at integer, deleted integer);")).toEqual([]);
  });

  it("isn't misled by a quote inside a bracketed name, or a keyword used as a quoted name", () => {
    expect(rules("CREATE TABLE [it's] (id text); DELETE FROM a; SELECT 'x';")).toEqual(["delete"]);
    expect(rules("ALTER TABLE a ADD `default` text NOT NULL;")).toEqual(["not-null-without-default"]);
    expect(rules("ALTER TABLE a DROP`b`;")).toEqual(["drop"]);
    const keyed = "ALTER TABLE a ADD b text NOT NULL REFERENCES c(id) ON DELETE SET DEFAULT;";
    expect(rules(keyed)).toEqual(["not-null-without-default"]);
  });

  it("flags a bound variable, whose name can hold a quote or comment mark that hides what follows", () => {
    expect(rules("SELECT $x('); DELETE FROM a; SELECT $y(');")).toEqual(["variable"]);
    expect(rules("SELECT @x(/*); DELETE FROM a;")).toEqual(["variable"]);
    expect(rules("SELECT :x('); UPDATE a SET b = 1; SELECT :y(');")).toEqual(["variable"]);
    expect(rules("INSERT INTO a (b) VALUES ('$5 @ 10:30 #1');")).toEqual([]);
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
