/**
 * Creates (or resets) the owner's account, in any ACCESS_MODE: public sign-up never makes an account for an address in
 * ADMIN_EMAILS. The owner runs it in their own shell: it asks for the email address and a password, which is hashed
 * here and never printed or saved in plain text.
 *
 *   npm run admin:create -- --env preview       (or --env production, or --local)
 *
 * The address must also be listed in the ADMIN_EMAILS secret to open /admin. Running it again sets a new password
 * and signs that account out everywhere.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

import { hashPassword } from "better-auth/crypto";

import { buildAdminSql } from "./lib/admin-sql.ts";
import { isMain } from "./lib/is-main.ts";

/** Matches MIN_PASSWORD_LENGTH and MAX_PASSWORD_LENGTH in app/lib/auth-config.server.ts (a test checks). */
export const PASSWORD_LENGTH = { min: 15, max: 128 } as const;

export function wranglerTarget(args: readonly string[]): string[] | null {
  if (args.length === 1 && args[0] === "--local") return ["--local"];
  const [flag, env] = args;
  if (args.length === 2 && flag === "--env" && (env === "preview" || env === "production")) {
    return ["--remote", "--env", env];
  }
  return null;
}

/** Reads one line from the terminal, optionally without echoing it. */
function ask(question: string, { hidden = false } = {}): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolveAnswer) => {
    reader.question(question, (answer) => {
      reader.close();
      if (hidden) process.stdout.write("\n");
      resolveAnswer(answer);
    });
    muted = hidden;
  });
}

async function main(root: string, args: string[]): Promise<void> {
  const target = wranglerTarget(args);
  if (!target) throw new Error("Usage: npm run admin:create -- --env preview | --env production | --local");
  const wrangler = resolve(root, "node_modules/wrangler/bin/wrangler.js");
  if (!existsSync(wrangler)) throw new Error("Wrangler is not installed. Run npm install first.");
  if (!process.stdin.isTTY) throw new Error("Run this in your own terminal: it asks for a password.");

  const email = (await ask("Admin email: ")).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("That doesn't look like an email address.");
  const password = await ask(`Password (at least ${PASSWORD_LENGTH.min} characters, not shown): `, { hidden: true });
  if (password.length < PASSWORD_LENGTH.min || password.length > PASSWORD_LENGTH.max) {
    throw new Error(`The password must be ${PASSWORD_LENGTH.min} to ${PASSWORD_LENGTH.max} characters.`);
  }
  if ((await ask("Same password again: ", { hidden: true })) !== password) throw new Error("The passwords differ.");

  const sql = buildAdminSql({ email, passwordHash: await hashPassword(password), now: Date.now() });
  const dir = mkdtempSync(join(tmpdir(), "admin-"));
  const file = join(dir, "admin.sql");
  try {
    writeFileSync(file, sql, { encoding: "utf8", mode: 0o600 });
    const result = spawnSync(
      process.execPath,
      [wrangler, "d1", "execute", "DB", ...target, "--config", "wrangler.jsonc", "--file", file],
      { cwd: root, stdio: "inherit" },
    );
    if (result.status !== 0) throw new Error("wrangler d1 execute failed. Are the migrations applied?");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("\nThe account is ready. List the same address in the ADMIN_EMAILS secret, then sign in at /sign-in.");
}

if (isMain(import.meta.url)) {
  await main(process.cwd(), process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
