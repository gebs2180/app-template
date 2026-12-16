/**
 * The Worker's fetch handler, minus the React Router build (workers/app.ts plugs that in, tests plug in a stub).
 * For every request it:
 *  1. validates configuration (refusing to serve on a bad config, e.g. a live Stripe key without the production flag),
 *  2. builds the per-request app context that loaders and actions read with `getApp(context)`,
 *  3. runs React Router,
 *  4. adds security headers and session cookies, and logs one structured line.
 * A server error on the way is logged, sent to Sentry (with a DSN) and emailed as an alert (observability.server.ts).
 */
import { RouterContextProvider } from "react-router";

import { createDb } from "../app/db/client.server";
import { appContext } from "../app/lib/app-context.server";
import { ConfigError, isLocalHostname, loadConfig } from "../app/lib/config.server";
import { reportFailure } from "../app/lib/alerts.server";
import { log, loggablePath, serializeError, withLogContext } from "../app/lib/log.server";
import { getAlertContext } from "../app/lib/mailer.server";
import { reportError, routeKey, withRequestAlerts, type RequestAlerts } from "../app/lib/observability.server";
import { countedView, recordPageView } from "../app/lib/page-views.server";
import { applySecurityHeaders } from "../app/lib/security-headers.server";

export type RouterRequestHandler = (request: Request, context: RouterContextProvider) => Promise<Response>;

function errorResponse(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

async function handle(
  requestHandler: RouterRequestHandler,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  requestId: string,
  alerts: RequestAlerts,
): Promise<Response> {
  const url = new URL(request.url);
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    log.error("config.invalid", { problems: error.problems });
    const local = env.APP_ENV === "local";
    return errorResponse(
      500,
      local
        ? `Configuration error. Fix these settings (see .dev.vars.example):\n- ${error.problems.join("\n- ")}\n`
        : "Service unavailable: configuration error.\n",
    );
  }

  // The top-level wrangler.jsonc environment is for local development only. If it ever gets deployed, refuse to
  // serve rather than run with local settings (console email that logs sign-in links, localhost callback URLs).
  if (config.appEnv === "local" && !isLocalHostname(url.hostname)) {
    log.error("config.local_env_deployed", { host: url.hostname });
    return errorResponse(500, "Service unavailable: configuration error.\n");
  }

  const responseHeaders = new Headers();
  const context = new RouterContextProvider();
  const db = createDb(env.DB);
  context.set(appContext, { env, ctx, config, db, requestId, responseHeaders });
  const key = routeKey(request.method, loggablePath(url.pathname));
  alerts.report = (error) => {
    ctx.waitUntil(reportFailure(getAlertContext({ config, db }), { source: "request", key, error }));
  };

  const response = await requestHandler(request, context);
  // Page views are part of the landing-page stack (WAITLIST_ENABLED).
  const source = config.features.waitlist ? countedView(request, response) : null;
  if (source) {
    // Counting never delays or breaks the page.
    ctx.waitUntil(
      recordPageView(db, source).catch((error: unknown) => {
        log.error("page_view.failed", { error: serializeError(error) });
      }),
    );
  }
  // Copy so headers are mutable whatever produced the response.
  const final = new Response(response.body, response);
  for (const cookie of responseHeaders.getSetCookie()) final.headers.append("Set-Cookie", cookie);
  return final;
}

export function createFetchHandler(requestHandler: RouterRequestHandler) {
  return async function fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const requestId = crypto.randomUUID();
    // Log the path only: query strings can carry tokens (verification links), and loggablePath removes the token
    // from password reset links.
    const alerts: RequestAlerts = {};
    const context = { requestId, method: request.method, path: loggablePath(url.pathname) };
    return withLogContext(context, () =>
      withRequestAlerts(alerts, async () => {
        const started = Date.now();
        let response: Response;
        try {
          response = await handle(requestHandler, request, env, ctx, requestId, alerts);
        } catch (error) {
          reportError(error, { phase: "request" });
          response = errorResponse(500, "Internal server error.\n");
        }
        applySecurityHeaders(response.headers, { isHttps: url.protocol === "https:" });
        response.headers.set("X-Request-Id", requestId);
        log.info("http.request", {
          status: response.status,
          durationMs: Date.now() - started,
          cfRay: request.headers.get("cf-ray") ?? undefined,
        });
        return response;
      }),
    );
  };
}
