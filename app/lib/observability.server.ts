/**
 * Error reporting. Every 5xx and unhandled exception goes to three places:
 *   1. a structured log line, `error.unhandled` (Workers Logs keeps 7 days);
 *   2. Sentry, when the Worker has a SENTRY_DSN secret (app/lib/sentry.server.ts; scrubbed, off without a DSN);
 *   3. an email alert to ADMIN_EMAILS, at most once an hour per route (app/lib/alerts.server.ts), when the request
 *      got far enough to have a valid configuration and a database.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { isRouteErrorResponse } from "react-router";

import { log, serializeError, type LogFields } from "./log.server";
import { captureError } from "./sentry.server";

/** Set by workers/handler.ts once a request has a configuration and database: raises the email alert. */
export interface RequestAlerts {
  report?: (error: unknown) => void;
}

const requestAlerts = new AsyncLocalStorage<RequestAlerts>();

/** Runs `fn` with a holder that workers/handler.ts fills in once the request can send alerts. */
export function withRequestAlerts<T>(alerts: RequestAlerts, fn: () => T): T {
  return requestAlerts.run(alerts, fn);
}

/** Ids and other unique segments become ":id", so one broken route is one alert, not one per record. */
export function routeKey(method: string, path: string): string {
  const segments = path
    .split("/")
    .map((segment) =>
      /\d/.test(segment) && segment.length >= 8 ? ":id" : segment.includes("@") ? ":id" : segment.slice(0, 40),
    );
  return `${method.toUpperCase()} ${segments.join("/") || "/"}`.slice(0, 200);
}

/** The status of a thrown or routing-generated response that is the client's fault (4xx), if `error` is one. */
function clientErrorStatus(error: unknown) {
  if (!(error instanceof Response) && !isRouteErrorResponse(error)) return undefined;
  const { status, statusText } = error;
  return status >= 400 && status < 500 ? { status, statusText } : undefined;
}

/**
 * Logs 5xx responses and exceptions as `error.unhandled`, sends them to Sentry and raises the request's alert.
 * Expected 4xx route responses (bots asking for /.env, a POST to a page without an action) are not errors: they get
 * their own events at a lower level and stay out of error tracking and alerts. The path comes from the request's log
 * context, without its query string. React Router's message for these repeats the raw path, so only the status is
 * logged.
 */
export function reportError(error: unknown, fields?: LogFields): void {
  const clientError = clientErrorStatus(error);
  if (clientError) {
    if (clientError.status === 404) log.info("http.not_found", { ...fields, ...clientError });
    else log.warn("http.client_error", { ...fields, ...clientError });
    return;
  }
  log.error("error.unhandled", { ...fields, error: serializeError(error) });
  try {
    captureError(error, fields);
    requestAlerts.getStore()?.report?.(error);
  } catch (reportFailed) {
    log.error("error.report_failed", { error: serializeError(reportFailed) });
  }
}
