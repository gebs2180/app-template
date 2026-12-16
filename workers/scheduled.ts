/** The Worker's scheduled handler: the Cron Triggers in wrangler.jsonc `triggers` (see app/lib/jobs.server.ts). */
import { createDb } from "../app/db/client.server";
import { type AlertContext, reportFailure } from "../app/lib/alerts.server";
import { loadConfig } from "../app/lib/config.server";
import { runScheduledJobs } from "../app/lib/jobs.server";
import { withLogContext } from "../app/lib/log.server";
import { getAlertContext } from "../app/lib/mailer.server";
import { reportError } from "../app/lib/observability.server";

export function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
  // Set once the configuration loads, so a later failure can still be emailed. A configuration that doesn't load
  // can't send email: that shows in the logs, in Sentry (with a DSN), and on every page as a 500.
  let app: AlertContext | undefined;
  ctx.waitUntil(
    withLogContext({ requestId: crypto.randomUUID(), method: "CRON", path: controller.cron }, async () => {
      try {
        const config = loadConfig(env);
        app = getAlertContext({ config, db: createDb(env.DB) });
        await runScheduledJobs(app, controller.cron, controller.scheduledTime);
      } catch (error) {
        reportError(error, { phase: "cron", cron: controller.cron });
        if (app) await reportFailure(app, { source: "cron", key: controller.cron, error }, controller.scheduledTime);
      }
    }),
  );
}
