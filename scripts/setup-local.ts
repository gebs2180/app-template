/**
 * One-time local setup: creates .dev.vars from .dev.vars.example with a freshly generated BETTER_AUTH_SECRET.
 * Never prints secret values. Leaves an existing .dev.vars alone.
 *
 *   npm run setup        (also applies migrations to the local D1 database)
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { isMain } from "./lib/is-main.ts";

export function createDevVars(example: string, secret: string): string {
  if (!/^BETTER_AUTH_SECRET=.*$/m.test(example)) throw new Error("BETTER_AUTH_SECRET line not found in the example");
  return example.replace(/^BETTER_AUTH_SECRET=.*$/m, () => `BETTER_AUTH_SECRET=${secret}`);
}

function main(root: string): void {
  const target = resolve(root, ".dev.vars");
  if (existsSync(target)) {
    console.log(".dev.vars already exists; left unchanged.");
    return;
  }
  const example = readFileSync(resolve(root, ".dev.vars.example"), "utf8");
  writeFileSync(target, createDevVars(example, randomBytes(32).toString("base64")), { encoding: "utf8" });
  console.log("Created .dev.vars with a generated BETTER_AUTH_SECRET.");
  console.log("Optional: add Stripe test keys (checkout) to .dev.vars. Emails are printed to the terminal.");
}

if (isMain(import.meta.url)) main(process.cwd());
