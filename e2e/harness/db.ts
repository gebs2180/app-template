/**
 * Reads an app server's local D1 directly, for the few facts no page shows (a deleted account's rows, say). Reads
 * only: tests change data through the app, like a user.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { type AppName, REPO_ROOT, stateDir } from "./env.ts";

const WRANGLER = resolve(REPO_ROOT, "node_modules/wrangler/bin/wrangler.js");

export function queryDb<Row = Record<string, unknown>>(app: AppName, sql: string): Row[] {
  if (!/^\s*select\b/i.test(sql)) throw new Error("queryDb only reads: write through the app instead.");
  const result = spawnSync(
    process.execPath,
    [
      WRANGLER,
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      stateDir(app),
      "--config",
      "wrangler.jsonc",
      "--json",
      "--command",
      sql,
    ],
    { cwd: REPO_ROOT, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" } },
  );
  if (result.status !== 0) throw new Error(`Reading the local database failed: ${result.stderr || result.stdout}`);
  const parsed = JSON.parse(result.stdout) as { results: Row[] }[];
  return parsed[0]?.results ?? [];
}
