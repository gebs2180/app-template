/**
 * GET /healthz: 200 when the Worker is up, its configuration is valid (invalid configuration is answered before
 * routing), D1 answers a query and every migration in this build has been applied; 503 otherwise. It also reports
 * the git commit the Worker was built from, so a deploy of stale code shows. The deploy pipeline's smoke step calls
 * it (scripts/smoke.ts).
 */
import { getApp } from "~/lib/app-context.server";
import { log, serializeError } from "~/lib/log.server";
import { missingMigrations } from "~/lib/migrations.server";

import type { Route } from "./+types/healthz";

export async function loader({ context }: Route.LoaderArgs) {
  const { db, env, config } = getApp(context);
  const about = {
    environment: config.appEnv,
    version: env.CF_VERSION_METADATA?.id ?? "unknown",
    commit: import.meta.env.APP_COMMIT ?? "unknown",
  };
  const headers = { "Cache-Control": "no-store" };
  let missing: string[];
  try {
    missing = await missingMigrations(db);
  } catch (error) {
    log.error("healthz.database_failed", { error: serializeError(error) });
    return Response.json({ status: "error", ...about, checks: { database: "error" } }, { status: 503, headers });
  }
  if (missing.length > 0) {
    // The code expects tables or columns the database doesn't have yet: run `npm run db:migrate:<env>`.
    log.error("healthz.migrations_missing", { missing });
    return Response.json(
      { status: "error", ...about, checks: { database: "ok", migrations: missing } },
      { status: 503, headers },
    );
  }
  return Response.json({ status: "ok", ...about, checks: { database: "ok", migrations: "ok" } }, { headers });
}
