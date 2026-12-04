/**
 * GET /healthz: 200 when the Worker is up, its configuration is valid (invalid configuration is answered before
 * routing) and D1 answers a query; 503 otherwise. The deploy pipeline's smoke step calls it (scripts/smoke.ts).
 */
import { sql } from "drizzle-orm";

import { getApp } from "~/lib/app-context.server";
import { log, serializeError } from "~/lib/log.server";

import type { Route } from "./+types/healthz";

export async function loader({ context }: Route.LoaderArgs) {
  const { db, env, config } = getApp(context);
  const version = env.CF_VERSION_METADATA?.id ?? "unknown";
  const headers = { "Cache-Control": "no-store" };
  try {
    await db.run(sql`select 1`);
    return Response.json(
      { status: "ok", environment: config.appEnv, version, checks: { database: "ok" } },
      { headers },
    );
  } catch (error) {
    log.error("healthz.database_failed", { error: serializeError(error) });
    return Response.json(
      { status: "error", environment: config.appEnv, version, checks: { database: "error" } },
      { status: 503, headers },
    );
  }
}
