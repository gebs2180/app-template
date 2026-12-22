/**
 * Starts one piece of the end-to-end run; playwright.config.ts runs it once per piece.
 *
 *   node e2e/harness/start.ts fakes         the local stand-ins for Stripe, Turnstile and the mail Worker
 *   node e2e/harness/start.ts app open      an app server: fresh local D1, migrations, the owner's account, then
 *   node e2e/harness/start.ts app invite    `wrangler dev` on the build from vite.e2e.config.ts
 *
 * Every var comes from ./env.ts on the command line: no .dev.vars, no login, no network.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { hashPassword } from "better-auth/crypto";

import { buildAdminSql } from "../../scripts/lib/admin-sql.ts";

import { ADMIN, APPS, type AppName, appVars, REPO_ROOT, SEED_INVITE_CODE, STATE_DIR, stateDir } from "./env.ts";
import { startFakes } from "./fakes.ts";

const WRANGLER = resolve(REPO_ROOT, "node_modules/wrangler/bin/wrangler.js");
const BUILT_CONFIG = resolve(REPO_ROOT, "build/server/wrangler.json");

/** Runs a Wrangler command to its end, with its output in the server's log file. */
function wrangler(args: string[], log: number): void {
  const result = spawnSync(process.execPath, [WRANGLER, ...args], {
    cwd: REPO_ROOT,
    stdio: ["ignore", log, log],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
  });
  if (result.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed: see .e2e/*.log`);
}

/** The owner's account and one many-use invite code, so tests can make accounts in invite mode. */
async function seedSql(): Promise<string> {
  const now = Date.now();
  const admin = buildAdminSql({ email: ADMIN.email, passwordHash: await hashPassword(ADMIN.password), now });
  const codeHash = createHash("sha256").update(SEED_INVITE_CODE).digest("hex");
  const invite =
    `INSERT INTO invite (id, code_hash, label, hint, max_uses, uses, expires_at, created_at) VALUES ` +
    `('e2e-seed-invite', '${codeHash}', 'End-to-end seed', '${SEED_INVITE_CODE.slice(0, 4)}', 100000, 0, ` +
    `${now + 24 * 60 * 60 * 1000}, ${now});`;
  return `${admin}${invite}\n`;
}

async function startApp(app: AppName): Promise<void> {
  if (!existsSync(BUILT_CONFIG)) {
    throw new Error("No end-to-end build found. Run `npm run e2e` (it builds first), not Playwright alone.");
  }
  // Every var comes from ./env.ts. This Wrangler doesn't copy the clone's .dev.vars or .env next to the built config
  // (checked with a throwaway file); if a later one does, the copy is dropped so it can't reach a run.
  for (const name of [".dev.vars", ".env"]) rmSync(join(dirname(BUILT_CONFIG), name), { force: true });
  const state = stateDir(app);
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state, { recursive: true });
  // The server's output (request logs, errors) goes to a file: read it when a journey fails. CI uploads it.
  const log = openSync(join(STATE_DIR, `${app}.log`), "w");

  wrangler(["d1", "migrations", "apply", "DB", "--local", "--persist-to", state, "--config", "wrangler.jsonc"], log);
  const seedFile = join(state, "seed.sql");
  writeFileSync(seedFile, await seedSql(), "utf8");
  wrangler(
    ["d1", "execute", "DB", "--local", "--persist-to", state, "--config", "wrangler.jsonc", "--file", seedFile],
    log,
  );

  const vars = Object.entries(appVars(app)).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
  const server = spawn(
    process.execPath,
    [
      WRANGLER,
      "dev",
      "--config",
      BUILT_CONFIG,
      "--port",
      String(APPS[app].port),
      "--ip",
      "127.0.0.1",
      // Each server gets its own devtools port, so two can run at once.
      "--inspector-port",
      String(APPS[app].port + 4000),
      "--persist-to",
      state,
      "--show-interactive-dev-session=false",
      ...vars,
    ],
    {
      cwd: REPO_ROOT,
      stdio: ["ignore", log, log],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
    },
  );
  server.on("exit", (code) => process.exit(code ?? 1));
  const stop = () => {
    server.kill();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const [piece, name] = process.argv.slice(2);
if (piece === "fakes") {
  await startFakes();
} else if (piece === "app" && name !== undefined && name in APPS) {
  await startApp(name as AppName);
} else {
  console.error("Usage: node e2e/harness/start.ts fakes | app <open|invite>");
  process.exit(1);
}
