/**
 * Seeds the LOCAL D1 database with a confirmed demo account and a few notes.
 *
 *   npm run db:seed
 *
 * Running it again replaces the demo account (with a new password). It prints the password once; it is a
 * throwaway local credential. Local only on purpose: there is no flag for preview or production databases.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { hashPassword } from "better-auth/crypto";

import { isMain } from "./lib/is-main.ts";

export const DEMO_EMAIL = "demo@example.test";
export const DEMO_NAME = "Demo User";

const DEMO_NOTES = [
  "Welcome! Notes are the example table: each one belongs to the signed-in user.",
  "Delete this note to see the delete action, or add your own above.",
];

/**
 * A random demo password: 18 bytes as base64url is 24 characters, above the app's minimum of 15
 * (MIN_PASSWORD_LENGTH in app/lib/auth-config.server.ts; test/node/scripts.test.ts checks the two agree).
 */
export function generateDemoPassword(): string {
  return randomBytes(18).toString("base64url");
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** SQL that replaces the demo user (and everything they own) with a fresh one. */
export function buildSeedSql(input: { userId: string; passwordHash: string; now: number }): string {
  const { userId, passwordHash, now } = input;
  const email = quote(DEMO_EMAIL);
  const ownedBy = `(SELECT id FROM user WHERE email = ${email})`;
  const statements = [
    // Children first, so this works whether or not foreign keys cascade.
    `DELETE FROM note WHERE user_id IN ${ownedBy};`,
    `DELETE FROM session WHERE user_id IN ${ownedBy};`,
    `DELETE FROM account WHERE user_id IN ${ownedBy};`,
    `UPDATE purchase SET user_id = NULL WHERE user_id IN ${ownedBy};`,
    `DELETE FROM user WHERE email = ${email};`,
    `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (${quote(userId)}, ${quote(DEMO_NAME)}, ${email}, 1, ${now}, ${now});`,
    `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (${quote(randomUUID())}, ${quote(userId)}, 'credential', ${quote(userId)}, ${quote(passwordHash)}, ${now}, ${now});`,
    ...DEMO_NOTES.map(
      (body, index) =>
        `INSERT INTO note (id, user_id, body, created_at, updated_at) VALUES (${quote(randomUUID())}, ${quote(userId)}, ${quote(body)}, ${now + index}, ${now + index});`,
    ),
  ];
  return `${statements.join("\n")}\n`;
}

async function main(root: string): Promise<void> {
  const wrangler = resolve(root, "node_modules/wrangler/bin/wrangler.js");
  if (!existsSync(wrangler)) throw new Error("Wrangler is not installed. Run npm install first.");

  const password = generateDemoPassword();
  const sql = buildSeedSql({ userId: randomUUID(), passwordHash: await hashPassword(password), now: Date.now() });

  const dir = mkdtempSync(join(tmpdir(), "seed-"));
  const file = join(dir, "seed.sql");
  try {
    writeFileSync(file, sql, "utf8");
    const result = spawnSync(
      process.execPath,
      [wrangler, "d1", "execute", "DB", "--local", "--config", "wrangler.jsonc", "--file", file],
      { cwd: root, stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error("wrangler d1 execute failed. Did you run `npm run setup` (it applies the migrations)?");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  console.log("\nSeeded the local database with a confirmed demo account:");
  console.log(`  Email:    ${DEMO_EMAIL}`);
  console.log(`  Password: ${password}`);
  console.log("Sign in at http://localhost:5173/sign-in (npm run dev). Run this again for a new password.");
}

if (isMain(import.meta.url)) await main(process.cwd());
