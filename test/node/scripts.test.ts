import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { nextSteps, renameApp, validateOptions } from "../../scripts/new-app.ts";
import { buildSeedSql, DEMO_EMAIL, generateDemoPassword } from "../../scripts/seed.ts";
import { createDevVars } from "../../scripts/setup-local.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const RENAMED_FILES = [
  "package.json",
  "package-lock.json",
  "wrangler.jsonc",
  "app/lib/site.ts",
  "DESIGN.md",
  "README.md",
];

let workDir: string | undefined;

/** A scratch copy of the files new-app edits. */
function copyTemplate(): string {
  workDir = mkdtempSync(join(tmpdir(), "new-app-"));
  for (const file of RENAMED_FILES) {
    mkdirSync(dirname(join(workDir, file)), { recursive: true });
    cpSync(join(repoRoot, file), join(workDir, file));
  }
  return workDir;
}

afterEach(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

describe("new-app", () => {
  const options = { slug: "card-ledger", name: "Card Ledger", description: "Keep track of a card collection." };

  it("renames the app everywhere it is named", () => {
    const root = copyTemplate();
    const changed = renameApp(root, options);
    expect(changed.sort()).toEqual([...RENAMED_FILES].sort());

    const read = (file: string) => readFileSync(join(root, file), "utf8");
    expect(JSON.parse(read("package.json"))).toMatchObject({ name: "card-ledger" });
    const lock = JSON.parse(read("package-lock.json")) as { name: string; packages: Record<string, { name?: string }> };
    expect(lock.name).toBe("card-ledger");
    expect(lock.packages[""]?.name).toBe("card-ledger");

    const wrangler = read("wrangler.jsonc");
    expect(wrangler).not.toContain("app-template");
    expect(wrangler).not.toContain("App Template");
    expect(wrangler).toContain('"name": "card-ledger"');
    expect(wrangler).toContain('"database_name": "card-ledger-preview"');
    expect(wrangler).toContain('"database_name": "card-ledger-production"');
    expect(wrangler).toContain("Card Ledger <");

    const site = read("app/lib/site.ts");
    expect(site).toContain('name: "Card Ledger",');
    expect(site).toContain('description: "Keep track of a card collection.",');
    expect(read("DESIGN.md")).not.toContain("App Template");
  });

  it("refuses to run twice unless forced", () => {
    const root = copyTemplate();
    renameApp(root, options);
    expect(() => renameApp(root, { ...options, slug: "other-name" })).toThrow(/already named "card-ledger"/);
    expect(renameApp(root, { ...options, slug: "other-name" }, { force: true })).toContain("package.json");
  });

  it.each([
    ["Card-Ledger", "uppercase"],
    ["1cards", "leading digit"],
    ["cards-", "trailing dash"],
    ["card--ledger", "double dash"],
    ["app-template", "template slug"],
    ["a".repeat(41), "too long"],
  ])("rejects the slug %s (%s)", (slug) => {
    expect(validateOptions({ slug, name: "Fine" })).not.toEqual([]);
  });

  it("rejects names that would break HTML or the email From header", () => {
    expect(validateOptions({ slug: "fine", name: 'Evil" <x@y>' })).not.toEqual([]);
    expect(validateOptions({ slug: "fine", name: "" })).not.toEqual([]);
    expect(validateOptions({ slug: "fine", name: "Fine", description: "x".repeat(101) })).not.toEqual([]);
  });

  it("lists the databases to create", () => {
    expect(nextSteps(options)).toContain("npx wrangler d1 create card-ledger-preview");
  });
});

describe("setup-local", () => {
  it("fills in BETTER_AUTH_SECRET and leaves the other lines alone", () => {
    const example = "# comment\nBETTER_AUTH_SECRET=\nSTRIPE_SECRET_KEY=\n";
    expect(createDevVars(example, "generated$&secret")).toBe(
      "# comment\nBETTER_AUTH_SECRET=generated$&secret\nSTRIPE_SECRET_KEY=\n",
    );
  });

  it("works on the committed .dev.vars.example", () => {
    const example = readFileSync(join(repoRoot, ".dev.vars.example"), "utf8");
    expect(createDevVars(example, "s3cret")).toMatch(/^BETTER_AUTH_SECRET=s3cret$/m);
  });
});

describe("seed", () => {
  it("replaces the demo user and quotes every value", () => {
    const sql = buildSeedSql({ userId: "user-1", passwordHash: "salt:hash'quote", now: 1_700_000_000_000 });
    expect(sql).toContain(`DELETE FROM user WHERE email = '${DEMO_EMAIL}';`);
    expect(sql).toContain("'salt:hash''quote'");
    expect(sql.indexOf("DELETE FROM note")).toBeLessThan(sql.indexOf("DELETE FROM user"));
    expect(sql.match(/INSERT INTO note/g)).toHaveLength(2);
  });

  it("makes a demo password the app accepts", () => {
    // auth-config.server.ts imports app code that Node can't load directly, so read the constant from its source.
    const source = readFileSync(join(repoRoot, "app/lib/auth-config.server.ts"), "utf8");
    const min = Number(/export const MIN_PASSWORD_LENGTH = (\d+);/.exec(source)?.[1]);
    const max = Number(/export const MAX_PASSWORD_LENGTH = (\d+);/.exec(source)?.[1]);
    expect(min).toBe(15);
    const password = generateDemoPassword();
    expect(password.length).toBeGreaterThanOrEqual(min);
    expect(password.length).toBeLessThanOrEqual(max);
  });
});
